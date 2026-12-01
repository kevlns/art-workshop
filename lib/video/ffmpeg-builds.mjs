// Copyright © 2026 Vant <sl_kevln@163.com>
const source = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/';
const assetSource = 'https://api.github.com/repos/eugeneware/ffmpeg-static/releases/assets/';
export const ffmpegRelease = 'b6.1.1';

function build(target, files) {
  return files.map(([name, id, size, sha256, unpackedSize, unpackedSha256]) => ({
    name,
    url: new URL(unpackedSize ? name + '-' + target + '.gz' : target + name, source).href,
    assetUrl: assetSource + id,
    size, sha256, unpackedSize, unpackedSha256,
  }));
}

export const ffmpegBuilds = {
  'win32-x64': build('win32-x64', [
    ['ffmpeg', 316528798, 29581307, '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77', 82797568, '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00'],
    ['ffprobe', 316529830, 29521644, 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d', 82668032, '3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4'],
    ['.LICENSE', 316529930, 35147, '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'],
    ['.README', 316529965, 39494, 'a636a7183c58006351acbaf35303c0ed85c6e1320fd4e80de453ba6157de6311'],
  ]),
  'darwin-arm64': build('darwin-arm64', [
    ['ffmpeg', 316528311, 19246198, '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa', 45568216, 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584'],
    ['ffprobe', 316528892, 19207077, 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be', 45528808, 'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64'],
    ['.LICENSE', 316528240, 4376, 'cb48bf09a11f5fb576cddb0431c8f5ed0a60157a9ec942adffc13907cbe083f2'],
    ['.README', 316528259, 1810, '05ba4b92c96605434b1aaae3eedf5a2c280c9607bf78ffca9a5b536d9af2dc6a'],
  ]),
  'darwin-x64': build('darwin-x64', [
    ['ffmpeg', 316528367, 25296431, '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106', 78862176, 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894'],
    ['ffprobe', 316528994, 25239438, 'd4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186', 78780408, 'fa3add0ce901f7241abe0dfc0155d958fc834aca3f8ce61f87cc712ae669c1e0'],
    ['.LICENSE', 316528264, 4346, '2e1d16c72fd74e12063776371da757322f8b77589386532f4fd8634bde7de1af'],
    ['.README', 316528268, 6227, 'e88a0325f8e5b75210355e37341824f074d3cd82def2125be54c914b62848a36'],
  ]),
};
