// Moore Subtitles landing page interactive subtitle preview (CSP-safe external script)
'use strict';

(() => {
  const dualBtn = document.getElementById('togDual');
  const spBtn = document.getElementById('togSpeaker');
  const songBtn = document.getElementById('togSong');
  const enLines = document.querySelectorAll('.sub-en');
  const spLines = document.querySelectorAll('.sub-speaker');
  const songLine = document.getElementById('previewSong');

  function bindToggle(btn, onToggle) {
    if (!btn) return;
    btn.addEventListener('click', () => {
      const next = !btn.classList.contains('on');
      btn.classList.toggle('on', next);
      btn.setAttribute('aria-pressed', String(next));
      onToggle(next);
    });
  }

  bindToggle(dualBtn, (on) => {
    enLines.forEach((el) => el.classList.toggle('is-hidden', !on));
  });

  bindToggle(spBtn, (on) => {
    spLines.forEach((el) => {
      const cls = el.dataset.color;
      if (cls) el.classList.toggle(cls, on);
    });
  });

  bindToggle(songBtn, (hide) => {
    if (songLine) songLine.classList.toggle('is-hidden', hide);
  });
})();
