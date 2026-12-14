// Keys that move the joystick in port 1 (they still type too unless keysOnly), for a game
// that reads it.
export default {
  ui: { title: 'Racer' },
  media: { file: 'games/RACER.PRG' },
  joystick: {
    keys: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], fire1: ['Space'] },
    keysOnly: true,
  },
};
