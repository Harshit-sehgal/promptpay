// Reads a timer length the way people type it: "40", "40m", "1h", "1:30" (h:mm), "1h 15m".
// Returns whole minutes from 1 to 180, or null when it cannot tell.
const MAX_MIN = 180;

function parseMinutes(input) {
  const s = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  let m = null;
  let match;
  if ((match = s.match(/^(\d{1,3})(m|min|mins)?$/))) m = Number(match[1]);
  else if ((match = s.match(/^(\d{1,2}):([0-5]\d)$/))) m = Number(match[1]) * 60 + Number(match[2]);
  else if ((match = s.match(/^(\d{1,2})h((\d{1,2})(m|min|mins)?)?$/)))
    m = Number(match[1]) * 60 + Number(match[3] || 0);
  return m >= 1 && m <= MAX_MIN ? m : null;
}

if (typeof module !== 'undefined') module.exports = { parseMinutes, MAX_MIN };
