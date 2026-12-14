// A game on a floppy disk image (.st or .msa): its boot sector runs if it has one, then the
// first program in its AUTO folder. Its files are on GEMDOS's drive too.
export default {
  ui: { title: 'Blob' },
  media: { file: 'games/blob.st' },
};
