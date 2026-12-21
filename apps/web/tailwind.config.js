const c = (v) => `color-mix(in srgb, var(--${v}) calc(<alpha-value> * 100%), transparent)`;
module.exports = {
  darkMode: 'class',
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: { extend: { colors: { bg: c('bg'), panel: c('panel'), line: c('line'), fg: c('fg'), mute: c('mute'), accent: c('accent'), ok: c('ok'), warn: c('warn'), bad: c('bad'), hover: c('hover'), 'accent-hover': c('accent-hover'), 'bad-hover': c('bad-hover') } } },
};
