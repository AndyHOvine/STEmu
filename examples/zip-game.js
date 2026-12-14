// A game of several files in a ZIP: all go onto GEMDOS's drive, and `run` says which program
// to start.
export default {
  ui: { title: 'Star Trader' },
  media: { file: 'games/startrader.zip', run: 'TRADER.PRG', args: '-nosound' },
};
