const { test } = require('node:test');
const assert = require('node:assert/strict');
const { photoRows } = require('../miniprogram/utils/photo-layout');
const wall = require('../miniprogram/pages/index/controllers/photo-wall');

test('一至九张保持照片顺序，双图四图用两列，多图尾行不留孤图', () => {
  const expected = [[1], [2], [3], [2, 2], [3, 2], [3, 3], [3, 2, 2], [3, 3, 2], [3, 3, 3]];
  for (let count = 1; count <= 9; count++) {
    const rows = photoRows(count);
    assert.deepEqual(
      rows.map((row) => row.pictures.length),
      expected[count - 1]
    );
    assert.deepEqual(
      rows.flatMap((row) => row.pictures.map((picture) => picture.index)),
      Array.from({ length: count }, (_, i) => i)
    );
  }
});

test('混合横竖图每行同高且铺满，不改变各图原始宽高比', () => {
  for (const ratios of [
    [0.75, 0.75],
    [2, 0.5, 1],
    [0.5, 3, 1, 2, 0.75, 1.5, 1],
  ]) {
    for (const row of photoRows(ratios.length, ratios)) {
      const available = 320 - row.gap;
      const height = available / row.ratio;
      const widths = row.pictures.map((picture) => (available * picture.ratio) / row.ratio);
      assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) + row.gap - 320) < 0.0001);
      row.pictures.forEach((picture, index) =>
        assert.ok(Math.abs(widths[index] / height - ratios[picture.index]) < 0.0001)
      );
    }
  }
  assert.deepEqual(
    photoRows(2, [0, Infinity]).map((row) => row.ratio),
    [2]
  );
});

test('网格加载只采纳当前图片尺寸，过期回调与离开页面不改布局', () => {
  const p = {
    ...wall,
    data: {
      view: 'photos',
      gate: false,
      wallPosts: [{ id: 'post', photos: [{}, {}], localImages: ['/a', '/b'] }],
    },
    setData(value) {
      Object.assign(this.data, value);
    },
  };
  const event = {
    currentTarget: { dataset: { id: 'post', index: 0, cover: '/a' } },
    detail: { width: 300, height: 400 },
  };
  p.wallPhotoLoaded(event);
  assert.equal(p.data.wallPosts[0].imageRatios[0], 0.75);
  assert.equal(p.data.wallPosts[0].imageRows[0].ratio, 1.75);
  const before = p.data.wallPosts;
  for (const change of [
    { ...event, detail: { width: 0, height: 400 } },
    { ...event, currentTarget: { dataset: { id: 'post', index: 0, cover: '/old' } } },
    { ...event, currentTarget: { dataset: { id: 'post', index: 8, cover: '/a' } } },
  ])
    p.wallPhotoLoaded(change);
  p.data.view = 'family';
  p.wallPhotoLoaded(event);
  assert.equal(p.data.wallPosts, before);
});
