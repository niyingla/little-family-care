const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const api = require('../miniprogram/utils/client');
let definition;
global.Page = (page) => {
  definition = page;
};
require('../miniprogram/pages/journal/index');
delete global.Page;

/**
 * 隔离微信页面生命周期，卸载后清理上报计时器和模拟接口。
 * @param {object} t 当前用例的清理上下文。
 * @returns {object} 真实页面定义与独立的显示数据。
 */
function createPage(t) {
  const original = api.call;
  const hasSession = api.hasFamilySession;
  api.hasFamilySession = () => true;
  const instance = {
    ...definition,
    data: structuredClone(definition.data),
    setData(change) {
      Object.assign(this.data, change);
    },
  };
  global.wx = {
    setNavigationBarTitle() {},
    nextTick(callback) {
      callback();
    },
    showToast() {},
  };
  t.after(() => {
    instance.onUnload();
    api.call = original;
    api.hasFamilySession = hasSession;
    delete global.wx;
  });
  return instance;
}

test('成长时间轴模板事件均在页面定义中实现', () => {
  const template = fs.readFileSync(
    path.join(__dirname, '../miniprogram/pages/journal/index.wxml'),
    'utf8'
  );
  for (const match of template.matchAll(/bind(?:tap|input|change)="(\w+)"/g))
    assert.equal(typeof definition[match[1]], 'function', match[1]);
});

test('两次测量按时间显示变化，加载旧页不重置当前宝宝，写失败保留草稿', async (t) => {
  const p = createPage(t);
  const calls = [];
  api.call = async (action, data) => {
    calls.push({ action, data });
    if (action === 'addGrowth') throw Error('输入不正确');
    return {
      today: '2026-12-12',
      babyName: '大宝',
      birthDate: '',
      nextCursor: data.cursor ? '' : 'earlier',
      entries: [{ kind: 'growth', id: data.cursor || 'latest' }],
      trends: {
        weight: [
          { date: '2026-12-12', value: 10.125 },
          { date: '2026-11-28', value: 10.1 },
        ],
      },
    };
  };
  await p.onLoad({ babyId: 'a' });
  assert.equal(p.data.trends[0].current, null);
  assert.match(p.data.trends[1].change, /\+0\.025 kg/);
  assert.equal(p.data.trends[1].bars[0].date, '2026-11-28');
  // 同屏两个指标独立选择，非法下标不能改变数据或触发网络查询。
  const pick = (position) =>
    p.pickMeasurement({ currentTarget: { dataset: { metric: 'weight', position } } });
  pick(0);
  pick(99);
  assert.equal(p.data.trends[1].current.value, 10.1);
  assert.equal(p.data.trends[1].change, '最早一笔');
  assert.equal(p.data.trends[0].current, null);
  pick(1);
  assert.match(p.data.trends[1].change, /\+0\.025 kg/);
  await p.loadEarlier();
  await p.loadEarlier();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].data, { mode: 'growth', babyId: 'a', cursor: 'earlier' });
  assert.deepEqual(
    p.data.entries.map((e) => e.id),
    ['latest', 'earlier']
  );
  p.toggleGrowthForm();
  p.data.draft.note = '第一次';
  await p.saveGrowth();
  assert.equal(p.data.draft.note, '第一次');
  assert.equal(p.data.error, '输入不正确');
  assert.equal(p.data.busy, false);
});

test('那年今日打开全家范围，删掉的照片不能误预览下一篇，失权立即撤下内容', async (t) => {
  const p = createPage(t);
  let query, redirect;
  global.wx.reLaunch = ({ url }) => {
    redirect = url;
  };
  api.call = async (action, data) => {
    if (action === 'listPhotoPosts')
      return { posts: [{ id: 'another', photos: [{ photoUrl: 'next' }] }] };
    query = data;
    return { today: '2026-12-12', nextCursor: '', entries: [{ id: 'gone', kind: 'photo' }] };
  };
  await p.onLoad({});
  assert.deepEqual(query, { mode: 'memories', babyId: '', cursor: '' });
  await assert.rejects(p.photoUrls('gone'), /删除/);
  api.call = async () => {
    throw Error('无权访问这个家庭');
  };
  await p.loadJournal();
  assert.deepEqual(p.data.entries, []);
  assert.equal(redirect, '/pages/index/index');
});
