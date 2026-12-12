const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const api = require('../miniprogram/utils/client');
let definition;
global.Page = (value) => {
  definition = value;
};
require('../miniprogram/pages/index/index');
delete global.Page;

function page() {
  return {
    ...definition,
    data: {
      ...definition.data,
      view: 'photos',
      gate: false,
      demo: false,
      babies: [],
      wallPosts: [],
    },
    _snapshot: { home: { tasks: [] } },
    recordActivity() {},
    setData(value) {
      Object.assign(this.data, value);
    },
  };
}

test('首次快照和动态列表都很慢时，宝宝下拉通过轻量请求先显示且展开不重复请求', async (t) => {
  const previous = api.call;
  t.after(() => {
    api.call = previous;
  });
  const p = page();
  p._snapshot = null;
  const calls = [];
  let contextDone, postsDone;
  api.call = (action) => {
    calls.push(action);
    return new Promise((resolve) => {
      if (action === 'photoWallContext') contextDone = resolve;
      else postsDone = resolve;
    });
  };
  const pending = p.openPhotoWall();
  p.openWallComposer();
  assert.deepEqual(calls, ['photoWallContext', 'listPhotoPosts']);
  contextDone({
    babies: [
      { id: 'a', name: '大宝' },
      { id: 'b', name: '二宝' },
    ],
  });
  await new Promise(setImmediate);
  assert.equal(p.data.wallLoading, true);
  assert.equal(p.data.wallTargetsReady, true);
  assert.deepEqual(
    p.data.wallComposerBabies.map((b) => b.name),
    ['家庭日常', '大宝', '二宝']
  );
  postsDone({ posts: [], nextCursor: '' });
  await pending;
});

test('照片列表加载后立即补齐宝宝选项，展开草稿和已选范围保持有效', async (t) => {
  const previous = api.call;
  t.after(() => {
    api.call = previous;
  });
  const p = page();
  p.preparePhotoWall();
  p.openWallComposer();
  p.data.wallDraft.text = '记录今天';
  api.call = async () => ({
    posts: [],
    nextCursor: '',
    babies: [
      { id: 'a', name: '大宝' },
      { id: 'b', name: '二宝' },
    ],
  });
  await p.loadPhotoWall(true);
  assert.deepEqual(
    p.data.wallComposerBabies.map((baby) => baby.name),
    ['家庭日常', '大宝', '二宝']
  );
  assert.equal(p.data.wallComposerOpen, true);
  assert.equal(p.data.wallDraft.text, '记录今天');
  p.changeWallComposerBaby({ detail: { value: '2' } });
  await p.loadPhotoWall(true);
  assert.equal(p.data.wallDraft.babyId, 'b');
  assert.equal(p.data.wallComposerIndex, 2);
});

test('迟到家庭快照更新已展开的宝宝下拉，名单换序不选错宝宝或丢照片', async (t) => {
  const previous = api.call;
  t.after(() => {
    api.call = previous;
  });
  const p = page();
  p.preparePhotoWall();
  p.syncWallTargets([
    { id: 'a', name: '大宝' },
    { id: 'b', name: '二宝' },
  ]);
  p.changeWallComposerBaby({ detail: { value: '2' } });
  p.data.wallDraft.photos = [{ photoId: 'photo:keep', path: '/local/keep' }];
  const draft = p.data.wallDraft;
  p.openWallComposer();
  p.renderRows = () => {};
  api.call = async () => ({
    actorId: 'owner',
    home: {
      ownerId: 'owner',
      babies: [
        { id: 'b', name: '小宝' },
        { id: 'a', name: '大宝' },
      ],
      members: [{ id: 'owner', name: '爸爸', active: true }],
    },
  });
  await p.loadSnapshot(false, {});
  assert.deepEqual(
    p.data.wallComposerBabies.map((b) => b.name),
    ['家庭日常', '小宝', '大宝']
  );
  assert.equal(p.data.wallComposerIndex, 1);
  assert.equal(p.data.wallComposerOpen, true);
  assert.equal(p.data.wallDraft, draft);
});

test('点赞只更新对应动态，保留图片和草稿，重复点击合并为一次请求', async (t) => {
  const previous = api.call;
  t.after(() => {
    api.call = previous;
  });
  const p = page(),
    postId = 'a'.repeat(32);
  const images = ['/local/a'];
  p.data.wallPosts = [{ id: postId, likedByMe: false, likes: [], localImages: images }];
  let resolve,
    calls = 0;
  api.call = (action, data) => {
    assert.equal(action, 'setPhotoPostLike');
    assert.deepEqual(data, { postId, liked: true });
    calls++;
    return new Promise((done) => {
      resolve = done;
    });
  };
  const event = { currentTarget: { dataset: { id: postId } } };
  const pending = p.toggleWallLike(event);
  await p.toggleWallLike(event);
  assert.equal(calls, 1);
  resolve({ likedByMe: true, likeCount: 1, likes: [{ id: 'dad', name: '爸爸' }] });
  await pending;
  assert.equal(p.data.wallPosts[0].likedByMe, true);
  assert.equal(p.data.wallPosts[0].likesLabel, '爸爸');
  assert.equal(p.data.wallPosts[0].localImages, images);
  assert.equal(p.data.wallPosts[0].likePending, false);
});

test('点赞迟到响应不覆盖离开照片墙后的动态，失败不提前改变点赞', async (t) => {
  const previous = { call: api.call, wx: global.wx };
  t.after(() => {
    api.call = previous.call;
    global.wx = previous.wx;
  });
  const messages = [];
  global.wx = { showToast: (info) => messages.push(info.title) };
  const p = page(),
    postId = 'a'.repeat(32);
  p.data.wallPosts = [{ id: postId, likedByMe: false, likes: [] }];
  api.call = async () => {
    throw Error('连接失败');
  };
  const event = { currentTarget: { dataset: { id: postId } } };
  await p.toggleWallLike(event);
  assert.equal(p.data.wallPosts[0].likedByMe, false);
  assert.equal(p.data.wallPosts[0].likePending, false);
  assert.equal(messages.length, 1);
  let finish;
  api.call = () =>
    new Promise((done) => {
      finish = done;
    });
  const pending = p.toggleWallLike(event);
  p.cancelWallCovers();
  const replacement = [{ id: postId, likedByMe: false, likes: [] }];
  p.data.wallPosts = replacement;
  finish({ likedByMe: true, likes: [{ id: 'dad', name: '爸爸' }], likeCount: 1 });
  await pending;
  assert.equal(p.data.wallPosts, replacement);
});

test('宝宝筛选头像随整块点击切换宝宝，不再拦截为头像放大', () => {
  const markup = fs.readFileSync('miniprogram/pages/index/index.wxml', 'utf8');
  const pills = markup.slice(
    markup.indexOf('<view class="baby-pills">'),
    markup.indexOf('</scroll-view>')
  );
  assert.match(pills, /bindtap="selectBaby"/);
  assert.doesNotMatch(pills, /previewFamilyAvatar|catchtap/);
});

test('多图仅在动态进入视口后下载所有照片，三并发、保留顺序且不预取旁页', async (t) => {
  const previous = { call: api.call, load: api.loadPrivateImage, wx: global.wx };
  t.after(() => {
    api.call = previous.call;
    api.loadPrivateImage = previous.load;
    global.wx = previous.wx;
  });
  let callback,
    active = 0,
    peak = 0;
  const requests = [],
    pending = [];
  const posts = [4, 9].map((count, i) => ({
    id: String(i + 1).repeat(32),
    createdAt: '2026-10-29T04:00:00Z',
    photos: Array.from({ length: count }, (_, j) => ({
      photoId: `${i}-${j}`,
      photoUrl: `/${i}-${j}`,
    })),
  }));
  api.call = async () => ({ posts, nextCursor: '' });
  api.loadPrivateImage = (url) =>
    new Promise((resolve) => {
      requests.push(url);
      peak = Math.max(peak, ++active);
      pending.push(() => {
        active--;
        resolve('/local' + url);
      });
    });
  const observer = {
    relativeToViewport() {
      return this;
    },
    observe(selector, cb) {
      callback = cb;
    },
    disconnect() {},
  };
  global.wx = { nextTick: (cb) => cb(), createIntersectionObserver: () => observer };
  const p = page();
  await p.loadPhotoWall(true);
  assert.equal(requests.length, 0);
  assert.equal(typeof callback, 'function');
  callback({ dataset: { id: posts[0].id }, intersectionRatio: 1 });
  await new Promise(setImmediate);
  assert.equal(requests.length, 3);
  while (pending.length) {
    pending.shift()();
    await new Promise(setImmediate);
  }
  assert.equal(peak, 3);
  assert.deepEqual(requests, ['/0-0', '/0-1', '/0-2', '/0-3']);
  assert.deepEqual(
    p.data.wallPosts[0].localImages,
    requests.map((url) => '/local' + url)
  );
  callback({ dataset: { id: posts[0].id }, intersectionRatio: 0 });
  assert.ok(p.data.wallPosts[0].localImages.every((url) => !url));
  callback({ dataset: { id: posts[1].id }, intersectionRatio: 1 });
  p.cancelWallCovers();
  while (pending.length) {
    pending.shift()();
    await new Promise(setImmediate);
  }
  assert.ok(p.data.wallPosts[1].localImages.every((url) => !url));
});

test('分享卡片使用第一张已加载的照片，未加入家庭不能读取原动态', async (t) => {
  const previous = { call: api.call, wx: global.wx };
  t.after(() => {
    api.call = previous.call;
    global.wx = previous.wx;
  });
  const p = page(),
    id = 'a'.repeat(32),
    scrolls = [];
  p.data.wallPosts = [
    {
      id,
      text: '家庭私密文字',
      photos: [{ photoUrl: '/secret' }, { photoUrl: '/other' }],
      localImages: ['wxfile://first.jpg', 'wxfile://second.jpg'],
    },
  ];
  const card = p.onShareAppMessage({ target: { dataset: { kind: 'photo', id } } });
  assert.equal(card.path, '/pages/index/index?post=' + id);
  assert.equal(card.imageUrl, 'wxfile://first.jpg');
  assert.doesNotMatch(JSON.stringify(card), /家庭私密文字|secret|invite|openid|owner/);
  p.receiveSharedPhoto({ post: id });
  p.data.gate = true;
  let calls = 0;
  api.call = async (action, data) => {
    calls++;
    assert.equal(action, 'listPhotoPosts');
    assert.equal(data.cursor, id);
    assert.equal(data.limit, 1);
    return { posts: [{ id, photos: [], createdAt: '2026-10-29T04:00:00Z' }] };
  };
  global.wx = { nextTick: (cb) => cb(), pageScrollTo: (value) => scrolls.push(value.selector) };
  await p.openSharedPhoto();
  assert.equal(calls, 0);
  p.data.gate = false;
  p.data.view = 'today';
  await p.openSharedPhoto();
  assert.equal(calls, 1);
  assert.equal(p.data.view, 'photos');
  assert.equal(p.data.wallPosts[0].id, id);
  assert.equal(p.data.sharedPhotoId, id);
  assert.deepEqual(scrolls, ['#photo-' + id]);
});

test('一至九张均按原索引显示，部分失败不影响其他照片，旧图片错误不抹掉新图', async (t) => {
  const previous = { call: api.call, load: api.loadPrivateImage, wx: global.wx };
  t.after(() => {
    api.call = previous.call;
    api.loadPrivateImage = previous.load;
    global.wx = previous.wx;
  });
  global.wx = undefined;
  for (let count = 1; count <= 9; count++) {
    const id = 'e'.repeat(32),
      p = page();
    api.call = async () => ({
      posts: [
        {
          id,
          createdAt: '2026-10-29T04:00:00Z',
          photos: Array.from({ length: count }, (_, index) => ({ photoUrl: '/picture-' + index })),
        },
      ],
    });
    api.loadPrivateImage = async (url) => {
      if (count === 9 && url === '/picture-4') throw new Error('单张下载失败');
      return '/local' + url;
    };
    await p.loadPhotoWall(true);
    assert.deepEqual(
      p.data.wallPosts[0].localImages,
      Array.from({ length: count }, (_, index) =>
        count === 9 && index === 4 ? '' : '/local/picture-' + index
      )
    );
    p.wallCoverError({ currentTarget: { dataset: { id, index: 0, cover: '/old' } } });
    assert.equal(p.data.wallPosts[0].localImages[0], '/local/picture-0');
  }
});

test('刚发布动态被当前筛选隐藏时仍能手动分享，删除后移除快捷入口', async (t) => {
  const previous = { call: api.call, wx: global.wx };
  t.after(() => {
    api.call = previous.call;
    global.wx = previous.wx;
  });
  const p = page(),
    id = 'd'.repeat(32);
  p.data.wallDraft = {
    babyId: 'family',
    text: '私有文字',
    photos: [{ photoId: 'uploaded', path: 'wxfile://just-published.jpg' }],
  };
  p.loadPhotoWall = async () => {};
  global.wx = { showToast() {}, showModal: async () => ({ confirm: true }) };
  api.call = async () => ({ postId: id });
  await p.publishWallPost();
  assert.equal(p.data.wallPublishedId, id);
  const card = p.onShareAppMessage({ target: { dataset: { kind: 'photo', id } } });
  assert.equal(card.path, '/pages/index/index?post=' + id);
  assert.equal(card.imageUrl, 'wxfile://just-published.jpg');
  p.data.wallPosts = [{ id, canDelete: true }];
  await p.deleteWallPost({ currentTarget: { dataset: { id } } });
  assert.equal(p.data.wallPublishedId, '');
  assert.equal(
    p.onShareAppMessage({ target: { dataset: { kind: 'photo', id } } }).path,
    '/pages/index/index'
  );
});

test('首图尚未加载时只读取第一张，读取期间失去权限或下载失败都使用默认封面', async (t) => {
  const original = api.loadPrivateImage;
  t.after(() => {
    api.loadPrivateImage = original;
  });
  const p = page();
  const id = 'f'.repeat(32);
  const event = { target: { dataset: { kind: 'photo', id } } };
  p.data.wallPosts = [{ id, photos: [{ photoUrl: '/first' }, { photoUrl: '/second' }] }];
  api.loadPrivateImage = async (url) => {
    assert.equal(url, '/first');
    return 'wxfile://fetched.jpg';
  };
  const share = p.onShareAppMessage(event);
  assert.equal(share.imageUrl, '/assets/photo-wall-share.png');
  assert.equal((await share.promise).imageUrl, 'wxfile://fetched.jpg');

  const pending = p.onShareAppMessage(event);
  p.data.gate = true;
  assert.equal((await pending.promise).imageUrl, '/assets/photo-wall-share.png');
  assert.equal(p.onShareAppMessage(event).path, '/pages/index/index');

  p.data.gate = false;
  api.loadPrivateImage = async () => {
    throw new Error('下载失败');
  };
  assert.equal((await p.onShareAppMessage(event).promise).imageUrl, '/assets/photo-wall-share.png');
});

test('直连后端的私有短链先下载到本地，再用作照片卡片封面', async (t) => {
  const original = { load: api.loadPrivateImage, wx: global.wx };
  t.after(() => {
    api.loadPrivateImage = original.load;
    global.wx = original.wx;
  });
  const p = page();
  const id = '2'.repeat(32);
  const url = 'https://example.test/api/avatar/test.jpg?signature=private';
  p.data.wallPosts = [{ id, photos: [{ photoUrl: url }], localImages: [url] }];
  api.loadPrivateImage = async () => url;
  global.wx = {
    async getImageInfo({ src }) {
      assert.equal(src, url);
      return { path: 'wxfile://downloaded.jpg' };
    },
  };
  const card = p.onShareAppMessage({ target: { dataset: { kind: 'photo', id } } });
  assert.equal(card.imageUrl, '/assets/photo-wall-share.png');
  assert.equal((await card.promise).imageUrl, 'wxfile://downloaded.jpg');
});

test('分享的旧动态被删后不显示下一条，连接失败可重试，离开后的结果不回写', async (t) => {
  const previous = api.call;
  t.after(() => {
    api.call = previous;
  });
  const id = 'b'.repeat(32),
    p = page();
  p.receiveSharedPhoto({ post: '../../private' });
  assert.equal(p._sharedPhoto, null);
  p.receiveSharedPhoto({ post: id });
  api.call = async () => {
    throw new Error('暂时无法连接');
  };
  await p.openSharedPhoto();
  assert.equal(p._sharedPhoto, id);
  assert.match(p.data.wallNotice, /重试|刷新/);
  api.call = async () => ({ posts: [{ id: 'c'.repeat(32), photos: [] }] });
  await p.openSharedPhoto();
  assert.equal(p.data.wallPosts.length, 0);
  assert.equal(p._sharedPhoto, null);
  assert.match(p.data.wallNotice, /删除|不可查看/);
  let resolve;
  api.call = () =>
    new Promise((done) => {
      resolve = done;
    });
  p.receiveSharedPhoto({ post: id });
  const loading = p.openSharedPhoto();
  p.cancelWallCovers();
  p.data.view = 'family';
  resolve({ posts: [{ id, photos: [], createdAt: '2026-10-29T04:00:00Z' }] });
  await loading;
  assert.equal(p.data.view, 'family');
  assert.equal(p.data.wallPosts.length, 0);
});
