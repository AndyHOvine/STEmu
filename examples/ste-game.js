// A game for the STE (its DMA sound, scrolling and blitter), with 1 MB, at 60 Hz, with scanlines.
export default {
  ui: { title: 'Scroller' },
  media: { file: 'games/SCROLL.PRG' },
  model: 'ste',
  memory: 1024,
  hz: 60,
  display: { scanlines: 0.35 },
};
