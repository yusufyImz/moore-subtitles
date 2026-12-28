// native-track.js — yalnızca <video> öğesinin kendisi tam ekran olduğunda yerel metin izi.
// Bu durumda sayfadaki katman görünmez; çeviri tarayıcının kendi altyazı çizimiyle gösterilir.
'use strict';

const NativeTrack = (() => {
  const LABEL = CRTR_PRODUCT;   // 'Moore Subtitles'
  const MIN_CUE_S = 0.05;

  let track = null;
  let trackVideo = null;
  let builtGen = null;          // null: ipuçları yeniden kurulmalı
  let builtDelay = 0;
  let builtDual = false;
  let textDirty = true;
  let cues = [];                // { cue, u, start, end }

  const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const owns = (tt) => !!track && tt === track;
  const isShowingOn = (v) => !!track && trackVideo === v && track.mode === 'showing';
  function markDirty() { textDirty = true; }
  function onEpisode(kind) {
    if (kind === 'reset') builtGen = null;
    textDirty = true;
  }

  function cueTimes(start, end, d) {
    const s = Math.max(0, start + d);
    return [s, Math.max(s + MIN_CUE_S, end + d)];
  }
  function rebuildCues(d) {
    if (track.cues) for (const c of Array.from(track.cues)) track.removeCue(c);
    cues = [];
    const Cue = window.VTTCue || window.TextTrackCue;
    for (const [start, end, u, atTop] of Sync.episode.cues) {
      const [s, e] = cueTimes(start, end, d);
      const cue = new Cue(s, e, '');
      if (atTop === 1) { try { cue.line = 1; } catch (ex) {} } // tabela satırı üstte
      track.addCue(cue);
      cues.push({ cue, u, start, end });
    }
    builtGen = Sync.episode.gen;
    builtDelay = d;
    textDirty = true;
  }
  function shiftCues(d) {
    for (const item of cues) {
      const [s, e] = cueTimes(item.start, item.end, d);
      item.cue.startTime = s;
      item.cue.endTime = e;
    }
    builtDelay = d;
  }
  function fillTexts(dual) {
    const ep = Sync.episode;
    for (const item of cues) {
      const tr = ep.tr[item.u];
      const orig = ep.uniq[item.u] || '';
      const text = Sync.songHidden(item.u) ? '' : (dual && tr && orig && tr !== orig ? tr + '\n' + orig : (tr || orig));
      item.cue.text = escapeText(text);
    }
    builtDual = dual;
    textDirty = false;
  }

  // need: video tam ekran ve çeviri açık
  function sync(v, need) {
    if (!need) {
      if (track && track.mode !== 'disabled') track.mode = 'disabled';
      return;
    }
    try {
      if (!track || trackVideo !== v) {
        track = v.addTextTrack('subtitles', LABEL, 'tr');
        trackVideo = v;
        builtGen = null;
      }
      const d = Sync.settings.delay || 0;
      const dual = !!Sync.settings.dual;
      if (builtGen !== Sync.episode.gen) rebuildCues(d);
      else if (builtDelay !== d) shiftCues(d);
      if (textDirty || builtDual !== dual) fillTexts(dual);
      track.mode = 'showing';
    } catch (e) {}
  }

  return { sync, owns, isShowingOn, markDirty, onEpisode };
})();
