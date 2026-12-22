/**
 * One 0–100 number for the whole preparation of a translation.
 *
 * The engine reports stages, and only one of them (the audio download) has a
 * percentage of its own. Every stage gets a share of the scale that starts where
 * the previous one ended, so the number never goes back whatever the order of the
 * stages, and 100 means that the translation is actually playing.
 */
const REQUEST_CAP = 5;
const PROCESSING_CAP = 95;
const OVERTIME_CAP = 98;
const DELIVERED_CAP = 99;
const DOWNLOAD_SHARE = 0.4;
const UPLOAD_SHARE = 0.2;

export function createProgress() {
  let state = 'off'; // 'off' | 'running' | 'done'
  let percent = 0;
  let stage = '';
  let base = 0;
  let cap = 0;
  // Stages without a number of their own creep towards the cap with this time
  // constant; 0 means the stage reports its own fraction.
  let tauMs = 0;
  let enteredAt = 0;
  let etaStart = 0;
  let etaLast = 0;

  function enter(name, nextCap, now, nextTauMs = 0) {
    if (stage === name) return;
    stage = name;
    base = percent;
    cap = Math.max(base, nextCap);
    tauMs = nextTauMs;
    enteredAt = now;
  }

  function advance(fraction) {
    const part = Math.min(1, Math.max(0, fraction));
    percent = Math.max(percent, base + (cap - base) * part);
  }

  function creep(now) {
    if (tauMs > 0) advance(1 - Math.exp(-Math.max(0, now - enteredAt) / tauMs));
  }

  function shareOfRest(share) {
    return percent + Math.max(0, PROCESSING_CAP - percent) * share;
  }

  function waiting(message, now) {
    const download = /^download (\d+)%$/.exec(message);
    if (download) {
      enter('download', shareOfRest(DOWNLOAD_SHARE), now);
      advance(Number(download[1]) / 100);
      return;
    }
    const upload = /^upload (\d+)\/(\d+)$/.exec(message);
    if (upload) {
      enter('upload', shareOfRest(UPLOAD_SHARE), now);
      // The chunk is only starting to be sent when it is reported.
      advance((Number(upload[1]) - 0.5) / Number(upload[2]));
      return;
    }
    const eta = /^~(\d+)s$/.exec(message);
    if (eta) {
      const left = Number(eta[1]);
      // A longer estimate than before starts a new countdown from this point.
      if (stage === 'processing' && left > etaLast) stage = '';
      if (stage !== 'processing') etaStart = left + 1;
      enter('processing', PROCESSING_CAP, now);
      etaLast = left;
      advance(1 - left / etaStart);
      return;
    }
    if (message === 'lively voice' || message === 'standard voice') {
      enter('delivered', DELIVERED_CAP, now, 3000);
    }
  }

  return {
    report(status, message, now) {
      if (state === 'running') creep(now);
      if (status === 'loading') {
        if (state !== 'running') {
          // 'restart' continues the same job after a server failure.
          if (message !== 'restart' || state === 'done') percent = 0;
          state = 'running';
          stage = '';
          enter('request', REQUEST_CAP, now, 4000);
        } else {
          // The second 'loading' of a session: the audio itself is being fetched.
          enter('delivered', DELIVERED_CAP, now, 3000);
        }
      } else if (status === 'playing') {
        if (state !== 'running') return;
        state = 'done';
        percent = 100;
      } else if (status === 'idle' || status === 'error') {
        state = 'off';
      } else if (state === 'running') {
        if (status === 'waiting') waiting(message || '', now);
        // The estimate ran out, or the server asked to try again.
        else if (status === 'retrying') {
          enter('overtime', Math.min(OVERTIME_CAP, percent + 4), now, 30000);
        }
      }
    },
    /** A whole percentage (100 only once playing), or null when nothing runs. */
    value(now) {
      if (state === 'off') return null;
      if (state === 'done') return 100;
      creep(now);
      return Math.min(DELIVERED_CAP, Math.floor(percent));
    }
  };
}
