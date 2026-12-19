// "Copy address" on the page a friend opens (src/sharePage.ts).
(function () {
  const btn = document.getElementById('copy');
  const label = btn.textContent;

  function copyByHand(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }

  btn.addEventListener('click', async function () {
    const url = btn.dataset.url;
    let ok = copyByHand(url);
    if (!ok && navigator.clipboard) {
      try { await navigator.clipboard.writeText(url); ok = true; } catch {}
    }
    if (!ok) { window.prompt('Copy this address:', url); return; }
    btn.textContent = 'Copied';
    setTimeout(function () { btn.textContent = label; }, 2000);
  });
})();
