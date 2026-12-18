// ==UserScript==
// @name         eCrew Pairing Saver - upload helper
// @namespace    v1-cut.pairing-saver
// @version      1.3
// @description  Companion to "eCrew Pairing Saver". Uploads the files it hands over to your private GitHub repository (the drop box), so nothing has to be downloaded on this device. Holds the GitHub token; the eCrew page never sees it.
// @homepageURL  https://github.com/V1-cut/ecrew-pairing-saver
// @supportURL   https://github.com/V1-cut/ecrew-pairing-saver/issues
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-pairing-saver-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-pairing-saver-helper.user.js
// @match        https://aims.atlasair.com/eCrew/Dashboard*
// @run-at       document-start
// @inject-into  content
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      api.github.com
// ==/UserScript==

/*
 * What this can do, and nothing else:
 *   - read and write state.json, and add files under inbox/, in ONE repository (the one you enter in set-up);
 *   - talk only to api.github.com.
 * It never contacts eCrew and never reads the page. Use a fine-grained token limited to that repository
 * (Contents: read and write).
 */
(function () {
  'use strict';
  if (window.top !== window) return;

  const gmGet = async (k, d) => { try { if (typeof GM !== 'undefined' && GM.getValue) return await GM.getValue(k, d); } catch (e) { } try { return GM_getValue(k, d); } catch (e) { return d; } };
  const gmSet = async (k, v) => { try { if (typeof GM !== 'undefined' && GM.setValue) return await GM.setValue(k, v); } catch (e) { } return GM_setValue(k, v); };
  const xhrFn = (typeof GM !== 'undefined' && GM.xmlHttpRequest) ? GM.xmlHttpRequest.bind(GM) : (typeof GM_xmlhttpRequest !== 'undefined' ? GM_xmlhttpRequest : null);

  const REPO_OK = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
  // names.json is published by the always-on Mac (through git, not through this helper) and only READ
  // here, so it is allowed for 'get' and refused for 'put' - see ops.put below.
  const PATH_OK = p => p === 'state.json' || p === 'names.json' || (/^inbox\/[0-9]{8}-[0-9]{6}\/(downloads|claude-inbound)\/[^\/\\]+$/.test(p) && !p.includes('..'));
  const enc = p => p.split('/').map(encodeURIComponent).join('/');

  function github(method, url, token, body) {
    return new Promise((res, rej) => {
      if (!xhrFn) return rej(new Error('This userscript manager has no GM.xmlHttpRequest.'));
      if (!/^https:\/\/api\.github\.com\//.test(url)) return rej(new Error('blocked'));
      xhrFn({
        method, url, data: body ? JSON.stringify(body) : undefined, timeout: 120000,
        headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
        onload: r => res({ status: r.status, text: r.responseText || '' }),
        onerror: () => rej(new Error('Could not reach GitHub.')), ontimeout: () => rej(new Error('GitHub did not answer in time.')),
      });
    });
  }
  const msgOf = r => { try { return JSON.parse(r.text).message || ('HTTP ' + r.status); } catch (e) { return 'HTTP ' + r.status; } };
  const fromB64 = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s+/g, '')), c => c.charCodeAt(0)));

  const ops = {
    async status() {
      const repo = await gmGet('repo', ''), token = await gmGet('token', '');
      // 'helper' must stay in step with @version above; they have drifted apart before.
      return { configured: !!(repo && token), repo: repo || null, helper: '1.3' };
    },
    async setup() {                                                      // asked for from the panel's "Drop box…" button
      const cur = await gmGet('repo', '');
      const repo = (prompt('Drop box: your private GitHub repository, as owner/name', cur || 'v1-cut/pairing-inbox') || '').trim();
      if (!repo) return { message: 'Drop box set-up cancelled.' };
      if (!REPO_OK.test(repo)) throw new Error('That is not owner/name.');
      const token = (prompt(`Paste the GitHub token for ${repo} (fine-grained, this repository only, Contents: read and write).` + (cur ? ' Leave empty to keep the one already stored.' : ''), '') || '').trim() || await gmGet('token', '');
      if (!token) return { message: 'Drop box set-up cancelled (no token).' };
      const r = await github('GET', `https://api.github.com/repos/${repo}`, token);
      if (r.status !== 200) throw new Error(`GitHub did not accept that for ${repo}: ${msgOf(r)}`);
      let info = {}; try { info = JSON.parse(r.text); } catch (e) { }
      if (info.private === false) throw new Error(`${repo} is a PUBLIC repository. Use a private one; nothing was stored.`);
      await gmSet('repo', repo); await gmSet('token', token);
      return { message: `Drop box set: ${repo}. Files will be uploaded there instead of downloaded.` };
    },
    async get({ path }) {
      if (!PATH_OK(path)) throw new Error('path not allowed');
      const repo = await gmGet('repo', ''), token = await gmGet('token', '');
      const r = await github('GET', `https://api.github.com/repos/${repo}/contents/${enc(path)}`, token);
      if (r.status === 404) return { text: null, sha: null };
      if (r.status !== 200) { const e = new Error('GitHub: ' + msgOf(r)); e.status = r.status; throw e; }
      const j = JSON.parse(r.text);
      return { text: fromB64(j.content || ''), sha: j.sha };
    },
    async put({ path, b64, message, sha }) {
      if (!PATH_OK(path)) throw new Error('path not allowed');
      if (path === 'names.json') throw new Error('names.json is written by the Mac, not from the browser');
      const repo = await gmGet('repo', ''), token = await gmGet('token', '');
      if (!repo || !token) throw new Error('The drop box is not set up.');
      const body = { message: String(message || 'Pairing Saver').slice(0, 200), content: b64 };
      if (sha) body.sha = sha;
      let r = await github('PUT', `https://api.github.com/repos/${repo}/contents/${enc(path)}`, token, body);
      if (r.status === 409 && !sha) { await new Promise(x => setTimeout(x, 1500)); r = await github('PUT', `https://api.github.com/repos/${repo}/contents/${enc(path)}`, token, body); }
      if (r.status !== 200 && r.status !== 201) { const e = new Error('GitHub: ' + msgOf(r)); e.status = r.status; throw e; }
      return { sha: JSON.parse(r.text).content.sha };
    },
  };

  let chain = Promise.resolve();                                         // one GitHub call at a time (commits must not race)
  document.addEventListener('ps-bridge-req', e => {
    let m; try { m = JSON.parse(e.detail); } catch (x) { return; }
    if (!m || !m.id || !ops[m.op]) return;
    const reply = o => document.dispatchEvent(new CustomEvent('ps-bridge-res', { detail: JSON.stringify({ id: m.id, ...o }) }));
    const job = () => ops[m.op](m).then(data => reply({ ok: true, data }),
      err => reply({ ok: false, error: String(err && err.message || err), status: (err && err.status) || undefined }));
    if (m.op === 'status') job(); else chain = chain.then(job);
  });
})();
