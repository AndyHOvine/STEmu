// Sharp pixels, no CRT effects, square pixels and whole-number scaling.

export default {
  ui: { title: 'My ST Game' },
  media: { file: 'games/GAME.PRG' },
  display: { filter: false, scanlines: 0, aspect: 'square', integerScale: true },
};
