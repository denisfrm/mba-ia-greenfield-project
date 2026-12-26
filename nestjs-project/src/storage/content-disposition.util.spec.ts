import { attachmentDisposition } from './content-disposition.util';

describe('attachmentDisposition', () => {
  it.each([
    ['holiday.mp4', 'holiday.mp4', 'holiday.mp4'],
    ['férias.mp4', 'f_rias.mp4', 'f%C3%A9rias.mp4'],
    ['a"; x="b.mp4', 'a_; x=_b.mp4', 'a%22%3B%20x%3D%22b.mp4'],
    ["it's (1)*.mp4", "it's (1)*.mp4", 'it%27s%20%281%29%2A.mp4'],
  ])('PLAY-03 names the download of %s', (filename, ascii, encoded) => {
    expect(attachmentDisposition(filename)).toBe(
      `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    );
  });
});
