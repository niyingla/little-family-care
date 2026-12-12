const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildFamily } = require('../scripts/build-family.cjs');

/**
 * 用实际构建出的微信入口测试，隔离每次构建，不读取线上家庭。
 * @param {object} t 测试生命周期。
 * @returns {object} 已初始化的各页面定义和构建目录。
 */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-tools-'));
  t.after(() => {
    delete global.Page;
    delete global.wx;
    // 仅回收本用例独占的临时包。
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const root = path.join(
    buildFamily(dir, { cloudRunEnvId: 'test', cloudRunService: 'test' }),
    'miniprogram'
  );
  const pages = {};
  for (const entry of require(path.join(root, 'app.json')).pages) {
    global.Page = (definition) => {
      pages[entry] = definition;
    };
    require(path.join(root, entry + '.js'));
  }
  return { root, pages };
}

test('微信家庭协作包全部页面的事件可用，只有邀请卡可携带加入参数，没有图文发布或分享入口', (t) => {
  const { root, pages } = fixture(t);
  const home = pages['pages/index/index'];
  assert.deepEqual(
    home.data.tabs.map((item) => item.id),
    ['today', 'history', 'tasks', 'family']
  );
  for (const key of [
    'publishWallPost',
    'chooseCompletionPhoto',
    'sendComment',
    'buildWallShareCard',
  ])
    assert.equal(home[key], undefined);
  assert.equal(pages['pages/journal/index'].previewMemory, undefined);
  const shares = [];
  for (const file of fs.readdirSync(root, { recursive: true })) {
    if (!file.endsWith('.wxml')) continue;
    const markup = fs.readFileSync(path.join(root, file), 'utf8');
    const key = file.split(path.sep)[1];
    const controller = pages['pages/' + key + '/index'];
    // 非首页独立页面也要校验绑定，避免误引用已移除的控制器。
    for (const match of markup.matchAll(/(?:bind|catch):?\w+="(\w+)"/g))
      assert.equal(typeof controller[match[1]], 'function', file + ': ' + match[1]);
    assert.doesNotMatch(markup, /照片墙|查看完成照片|那年今日|评论|分享给家人|<textarea/);
    if (markup.includes('open-type="share"')) shares.push(path.basename(file));
  }
  assert.deepEqual(shares, ['forms.wxml']);
});

test('真实包首次从邀请打开可离线认领、打勾，主动连接后才读取邀请，示例不写入家庭', async (t) => {
  const { pages } = fixture(t);
  const home = pages['pages/index/index'];
  const local = new Map();
  const p = {
    ...home,
    data: structuredClone(home.data),
    setData(fields) {
      Object.assign(this.data, fields);
    },
  };
  const actions = [];
  global.wx = {
    getStorageSync: (key) => local.get(key),
    setStorageSync: (key, data) => local.set(key, data),
    showToast() {},
    showModal() {
      throw Error('未预期弹窗');
    },
    login({ success }) {
      actions.push('login');
      success({ code: 'fake' });
    },
    cloud: {
      init() {
        actions.push('init');
      },
      async callContainer({ path, data }) {
        actions.push(data.action || path);
        const value =
          path === '/api/login'
            ? { token: 'fake' }
            : data.action === 'bootstrap'
              ? { member: false, canCreate: false, ownerConfigured: true }
              : { name: '测试成员', relation: '爸爸' };
        return { statusCode: 200, data: { ok: true, data: value } };
      },
    },
  };
  t.after(() => p.onUnload());
  await p.onLoad({ invite: 'a'.repeat(32) });
  const event = { currentTarget: { dataset: { id: p.data.rows[0].id } } };
  await p.toggleClaim(event);
  assert.equal(p.data.rows[0].claimedByMe, true);
  await p.toggle(event);
  assert.equal(p.data.doneCount, 1);
  assert.deepEqual(actions, []);
  await p.navigateTab({ currentTarget: { dataset: { id: 'history' } } });
  await p.toggleCalendar();
  assert.ok(p.data.calendar.cells.length >= 28);
  assert.deepEqual(actions, []);
  await p.leaveDemo();
  assert.equal(p.data.gate, true);
  assert.equal(p.data.owner, false);
  assert.equal(p.data.rows.length, 0);
  assert.equal(p.data.joinName, '测试成员');
  assert.deepEqual(actions, ['login', 'init', '/api/login', 'bootstrap', 'previewInvite']);
});

test('未登录直达时间轴返回首页；登录后只请求数值模式，草稿不能携带图文内容', async (t) => {
  const { root, pages } = fixture(t);
  const page = pages['pages/journal/index'];
  const api = require(path.join(root, 'utils/client.js'));
  let route;
  global.wx = {
    reLaunch: ({ url }) => {
      route = url;
    },
    setNavigationBarTitle() {},
  };
  page.onLoad({ babyId: 'a' });
  assert.equal(route, '/pages/index/index');
  const p = {
    ...page,
    _closed: false,
    data: structuredClone(page.data),
    setData(values) {
      Object.assign(this.data, values);
    },
  };
  t.after(() => p.onUnload());
  api.hasFamilySession = () => true;
  const calls = [];
  api.call = async (action, data) => {
    calls.push({ action, data });
    return { entries: [], trends: {}, nextCursor: '', today: '2026-12-12' };
  };
  await p.onLoad({ babyId: 'a', mode: 'memories' });
  assert.equal(calls[0].data.mode, 'measurements');
  p.data.draft = { date: '2026-12-12', height: '89', weight: '', note: '不应发送' };
  p.changeGrowth = (action, data) => {
    assert.deepEqual(data, { babyId: 'a', date: '2026-12-12', height: '89', weight: '' });
  };
  p.saveGrowth();
});
