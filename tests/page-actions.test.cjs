const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../miniprogram/utils/client');
let definition;
global.Page = (value) => {
  definition = value;
};
require('../miniprogram/pages/index/index');
delete global.Page;

function pageWith(row) {
  return {
    ...definition,
    data: {
      ...definition.data,
      gate: false,
      demo: false,
      rows: [row],
      today: '2026-10-28',
      date: '2026-10-28',
    },
    recordActivity() {},
    setData(update) {
      Object.assign(this.data, update);
    },
    refresh: async () => {},
  };
}

test('家庭日历能从月底翻到二月，生日迟到不覆盖本月选择，家庭和宝宝计划同日展示', async (t) => {
  const page = pageWith({});
  const d = require('../miniprogram/utils/domain');
  const home = d.createDemo('2028-01-31');
  home.tasks.push({
    id: 'appointment',
    scope: 'family',
    versions: [
      {
        title: '预约',
        frequency: 'once',
        effectiveDate: '2028-02-01',
        startDate: '2028-02-29',
        executionTime: '10:00',
      },
    ],
  });
  page._snapshot = { home };
  page.data.date = '2028-01-31';
  const original = api.call;
  t.after(() => {
    api.call = original;
  });
  const pending = {};
  api.call = async (action, data) =>
    new Promise((resolve) => {
      pending[data.month] = resolve;
    });
  const jan = page.toggleCalendar();
  const feb = page.moveMonth({ currentTarget: { dataset: { step: 1 } } });
  page.pickCalendarDay({ currentTarget: { dataset: { date: '2028-02-29' } } });
  pending['2028-02']({ events: [{ name: '家人', date: '2028-02-29' }] });
  await feb;
  pending['2028-01']({ events: [] });
  await jan;
  const { calendar } = page.data;
  assert.equal(calendar.date, '2028-02-29');
  assert.equal(calendar.cells.filter((cell) => !cell.blank).length, 29);
  assert.ok(calendar.agenda.some((row) => row.title === '预约' && row.time === '10:00'));
  assert.ok(calendar.agenda.some((row) => row.subject === '大宝'));
  assert.ok(calendar.agenda.some((row) => row.special));
  assert.equal(page.data.date, '2028-01-31');
});

test('点日历安排按所属宝宝或家庭进入当天历史，切页后的旧点击无效', async () => {
  const p = pageWith({});
  p.data.calendarOpen = true;
  const date = '2026-10-27';
  const agenda = [
    { key: 'one', scope: 'baby', babyId: 'b2' },
    { key: 'two', scope: 'family' },
    { key: 'birthday', special: true },
  ];
  p.data.calendar = { date, agenda };
  const targets = [];
  p.refresh = async (_, target) => targets.push(target);
  const open = (key) => p.openAgendaHistory({ currentTarget: { dataset: { key } } });
  await open('one');
  await open('two');
  await open('birthday');
  // 未来无历史，已有同步完成前离开日历也不得强行切回。
  p.data.calendar.date = '2026-10-29';
  await open('one');
  p.data.calendar.date = date;
  p._refreshPromise = Promise.resolve().then(() => {
    p.data.calendarOpen = false;
  });
  await open('two');
  assert.deepEqual(
    targets,
    ['baby', 'family'].map((scope) => ({
      view: 'history',
      date,
      scope,
      selectedBaby: scope === 'baby' ? 'b2' : 'all',
      calendarOpen: false,
      filter: 'all',
    }))
  );
});

test('家人认领后弹出确认时防连点，跨日不得误勾第二天', async (t) => {
  const p = pageWith({ id: 'task', claimedBy: 'other', claimName: '家人' });
  const event = { currentTarget: { dataset: { id: 'task' } } };
  const before = global.wx;
  t.after(() => {
    global.wx = before;
  });
  let prompts = 0;
  const sent = [];
  p.data.demo = true;
  global.wx = {
    showModal: async () => {
      prompts++;
      p.data.today = p.data.date = '2026-10-29';
      return { confirm: true };
    },
  };
  p.run = async (_, payload) => sent.push(payload);
  await Promise.all([p.toggle(event), p.toggle(event)]);
  assert.equal(prompts, 1);
  assert.equal(sent.length, 0);
  // 过期确认也要解锁，下次点击新日期才允许提交。
  await p.toggle(event);
  assert.equal(sent[0].date, '2026-10-29');
});

test('跨午夜或重复点击认领不重复提交，也不占用第二天的事项', async () => {
  const p = pageWith({ id: 'today', revision: 3 });
  const event = { currentTarget: { dataset: { id: 'today' } } };
  const sent = [];
  p.run = async (action, input) => {
    sent.push({ action, input });
    return {};
  };
  p._refreshPromise = Promise.resolve().then(() => {
    p.data.date = '2026-10-29';
  });
  await p.toggleClaim(event);
  assert.equal(sent.length, 0);
  await Promise.all([p.toggleClaim(event), p.toggleClaim(event)]);
  assert.deepEqual(sent, [
    {
      action: 'setClaim',
      input: { date: '2026-10-29', taskId: 'today', claimed: true, expectedRevision: 3 },
    },
  ]);
});

test('评论发送中保留页面的点赞和图片，过期回包不进入另一篇动态', async (t) => {
  const original = api.call;
  t.after(() => {
    api.call = original;
  });
  const p = pageWith({});
  p.data.view = 'photos';
  p.data.wallPosts = [{ id: 'post', comments: [{ id: 'c', name: '妈妈' }], cover: 'original' }];
  p.openComment({ currentTarget: { dataset: { id: 'post', reply: 'c' } } });
  p.data.commentDraft.text = '收到';
  let finish;
  api.call = async (action, data) => {
    assert.equal(action, 'addPhotoComment');
    assert.equal(data.replyTo, 'c');
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  p._wallGeneration = 3;
  const request = p.sendComment();
  p.data.wallPosts[0].likedByMe = true;
  p._wallGeneration++;
  finish({ comments: [{ name: '爸爸' }], commentCount: 1 });
  await request;
  assert.equal(p.data.wallPosts[0].cover, 'original');
  assert.equal(p.data.wallPosts[0].likedByMe, true);
  assert.equal(p.data.wallPosts[0].comments[0].name, '妈妈');
  assert.equal(p.data.busy, false);
});

test('切到微信聊天中断取图，但已经送达的点赞与评论仍然完成并解锁', async (t) => {
  const p = pageWith({});
  const previous = api.call;
  t.after(() => {
    api.call = previous;
  });
  p.data.view = 'photos';
  p._wallGeneration = 7;
  p.data.wallPosts = [{ id: 'p', likes: [], likedByMe: false }];
  p.data.commentDraft = { postId: 'p', text: '好呀' };
  // 交错完成两个请求，防止评论更新覆盖同一帖子的点赞。
  api.call = async (action) =>
    action === 'addPhotoComment'
      ? { comments: [{ id: 'c' }], commentCount: 1 }
      : { likes: [{ name: '妈妈' }], likedByMe: true };
  const like = p.toggleWallLike({ currentTarget: { dataset: { id: 'p' } } });
  const comment = p.sendComment();
  p.onHide();
  await Promise.all([like, comment]);
  assert.equal(p.wallImageTaskActive({ generation: 7, id: 'p' }), false);
  assert.equal(p.data.wallPosts[0].likePending, false);
  assert.equal(p.data.wallPosts[0].likedByMe, true);
  assert.equal(p.data.commentDraft, null);
  assert.equal(p.data['wallPosts[0].commentCount'], 1);
  assert.equal(p.data.busy, false);
});

test('切换宝宝筛选时，即使查询失败也不把别的宝宝照片挂在新名字下', async (t) => {
  const p = pageWith({});
  const previous = api.call;
  t.after(() => {
    api.call = previous;
  });
  p.data.view = 'photos';
  p.data.wallBabyOptions = [{ id: 'all' }, { id: 'b2' }];
  p.data.wallPosts = [{ id: 'old' }];
  p.data.wallCursor = 'old';
  p.data.commentDraft = { postId: 'old', text: '回复' };
  api.call = async () => {
    throw Error('请重试');
  };
  await p.changeWallBaby({ detail: { value: 1 } });
  assert.equal(p.data.wallBabyId, 'b2');
  assert.deepEqual(p.data.wallPosts, []);
  assert.equal(p.data.commentDraft, null);
  assert.equal(p.data.wallCursor, '');
  assert.equal(p.data.wallNotice, '请重试');
});

test('管理员先填写身份再生成邀请，卡片不含称呼和家庭身份', async (t) => {
  const originalCall = api.call,
    previousWx = global.wx;
  t.after(() => {
    api.call = originalCall;
    global.wx = previousWx;
  });
  global.wx = { showToast() {} };
  const page = pageWith({});
  page.openInvite();
  assert.equal(page.data.modal, 'invite');
  assert.equal(page.data.inviteToken, '');
  page.data.inviteForm = { name: '晓红', relation: '妈妈' };
  api.call = async (action, data) => {
    assert.equal(action, 'makeInvite');
    assert.deepEqual(data, { name: '晓红', relation: '妈妈' });
    return { token: 'a'.repeat(32) };
  };
  await page.makeInvite();
  const card = page.onShareAppMessage({});
  assert.equal(card.path, '/pages/index/index?invite=' + 'a'.repeat(32));
  assert.doesNotMatch(card.title + card.path, /晓红|妈妈/);
});

test('打开邀请预填称呼和身份，申请提交用户确认后的信息', async (t) => {
  const originalCall = api.call;
  t.after(() => {
    api.call = originalCall;
  });
  const page = pageWith({});
  page.data.gate = true;
  page.data.token = 'b'.repeat(32);
  api.call = async (action, data) => {
    assert.equal(action, 'previewInvite');
    assert.equal(data.token, 'b'.repeat(32));
    return { name: '晓红', relation: '妈妈' };
  };
  await page.loadInvitePreview();
  assert.equal(page.data.joinName, '晓红');
  assert.equal(page.data.joinRelation, '妈妈');
  page.data.joinName = '小红';
  page.data.joinRelation = '家人';
  page.run = async (action, data) => {
    assert.equal(action, 'applyInvite');
    assert.deepEqual(data, { token: 'b'.repeat(32), name: '小红', relation: '家人' });
    return {};
  };
  page.boot = async () => {};
  await page.joinFamily();
});

test('拍照取消和上传失败不误完成，照片上传成功后才关联当天记录', async (t) => {
  const previousWx = global.wx;
  t.after(() => {
    global.wx = previousWx;
  });
  global.wx = { showActionSheet: async () => ({ tapIndex: 0 }) };
  const row = { id: 'c'.repeat(32), scope: 'family', done: false, revision: 0 };
  const page = pageWith(row),
    calls = [];
  page.run = async (...args) => calls.push(args);
  page.chooseCompletionPhoto = async () => null;
  await page.toggle({ currentTarget: { dataset: { id: row.id } } });
  assert.equal(calls.length, 0);
  page.chooseCompletionPhoto = async () => 'photo:' + 'b'.repeat(32) + '.jpg';
  await page.toggle({ currentTarget: { dataset: { id: row.id } } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'complete');
  assert.equal(calls[0][1].photoId, 'photo:' + 'b'.repeat(32) + '.jpg');
  assert.equal(calls[0][1].date, '2026-10-28');
  assert.equal(calls[0][1].done, true);
});

test('切换邀请码后忽略旧请求返回，预填不能覆盖用户已经输入的称呼', async (t) => {
  const originalCall = api.call;
  t.after(() => {
    api.call = originalCall;
  });
  const page = pageWith({});
  page.data.gate = true;
  page.data.token = 'c'.repeat(32);
  let finish;
  api.call = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = page.loadInvitePreview();
  page.data.token = 'd'.repeat(32);
  finish({ name: '旧家人', relation: '妈妈' });
  await pending;
  assert.equal(page.data.joinName, '');
  assert.equal(page.data.joinRelation, '');
  page.data.joinName = '自己填写';
  api.call = async () => ({ name: '管理员预填', relation: '妈妈' });
  await page.loadInvitePreview();
  assert.equal(page.data.joinName, '自己填写');
  assert.equal(page.data.joinRelation, '妈妈');
});

test('完成成功才显示感谢，保存失败和撤销不误报完成；分享不携带成员身份或邀请', async (t) => {
  const previousWx = global.wx,
    previousCall = api.call;
  const toasts = [];
  global.wx = {
    showToast: (value) => toasts.push(value.title),
    showModal: async () => ({ confirm: true }),
    showActionSheet: async () => ({ tapIndex: 1 }),
  };
  t.after(() => {
    global.wx = previousWx;
    api.call = previousCall;
  });
  const row = {
    id: 'b'.repeat(32),
    scope: 'baby',
    subjectName: '朵朵',
    title: '整理外出用品',
    done: false,
    revision: 0,
  };
  const page = pageWith(row);
  api.call = async () => ({ message: '已保存' });
  await page.toggle({ currentTarget: { dataset: { id: row.id } } });
  assert.deepEqual(toasts, ['辛苦了，感谢你对朵朵的付出 ♡']);
  toasts.length = 0;
  api.call = async () => {
    throw new Error('版本冲突');
  };
  await page.toggle({ currentTarget: { dataset: { id: row.id } } });
  assert.deepEqual(toasts, []);
  row.done = true;
  api.call = async () => ({ message: '已保存' });
  await page.toggle({ currentTarget: { dataset: { id: row.id } } });
  assert.deepEqual(toasts, ['已撤销打勾']);
  const card = page.onShareAppMessage({ target: { dataset: { id: row.id } } });
  assert.match(card.title, /整理外出用品/);
  assert.doesNotMatch(card.path, /invite|openid|actorId/);
});

test('B打开任务卡片先通过家庭访问控制，受邀加入后定位事项；旧卡片只读历史', async (t) => {
  const previousWx = global.wx;
  const positions = [];
  global.wx = {
    nextTick: (callback) => callback(),
    pageScrollTo: (value) => positions.push(value.selector),
  };
  t.after(() => {
    global.wx = previousWx;
  });
  const id = 'c'.repeat(32);
  const page = pageWith({ id, scope: 'family' });
  page.receiveSharedTask({ task: id, date: '2026-10-27' });
  page.data.gate = true;
  await page.openSharedTask();
  assert.equal(positions.length, 0);
  assert.ok(page._sharedTask);
  page.data.gate = false;
  const snapshot = { home: { createdDate: '2026-10-01', tasks: [{ id, scope: 'family' }] } };
  page._snapshot = snapshot;
  page.refresh = async (quiet, target) => {
    page.setData(target);
    page._snapshot = { ...snapshot, date: target.date };
    page.data.rows = [{ id, scope: 'family' }];
    return true;
  };
  await page.openSharedTask();
  assert.equal(page.data.view, 'history');
  assert.equal(page.data.scope, 'family');
  assert.equal(page.data.date, '2026-10-27');
  assert.deepEqual(positions, ['#task-' + id]);
});

test('历史分享加载失败保持原日期和数据，保留目标供下拉刷新后定位', async (t) => {
  const previousWx = global.wx,
    previousCall = api.call;
  const positions = [];
  global.wx = {
    showToast() {},
    stopPullDownRefresh() {},
    nextTick: (callback) => callback(),
    pageScrollTo: (value) => positions.push(value.selector),
  };
  t.after(() => {
    global.wx = previousWx;
    api.call = previousCall;
  });
  const id = 'd'.repeat(32);
  const page = pageWith({ id, scope: 'family', done: true });
  page.data.scope = 'family';
  page.refresh = definition.refresh;
  const home = {
    ownerId: 'owner',
    createdDate: '2026-10-01',
    babies: [],
    members: [{ id: 'owner', name: '妈妈', active: true }],
    tasks: [
      {
        id,
        scope: 'family',
        versions: [
          {
            effectiveDate: '2026-10-01',
            startDate: '2026-10-01',
            frequency: 'daily',
            title: '整理外出用品',
            assigneeId: 'owner',
          },
        ],
      },
    ],
  };
  page._snapshot = {
    home,
    date: '2026-10-28',
    actorId: 'owner',
    day: { records: { [id]: { done: true } } },
    messages: [],
  };
  page.receiveSharedTask({ task: id, date: '2026-10-27' });
  api.call = async () => {
    throw new Error('家庭服务暂时连接不上');
  };
  await page.openSharedTask();
  assert.equal(page.data.view, 'today');
  assert.equal(page.data.date, '2026-10-28');
  assert.equal(page.data.rows[0].done, true);
  assert.equal(page._snapshot.date, '2026-10-28');
  assert.deepEqual(page._sharedTask, { id, date: '2026-10-27' });
  assert.equal(page.data.sharedTaskId, '');
  assert.equal(positions.length, 0);
  assert.match(page.data.sharedTaskNotice, /下拉刷新/);
  // 失败后页面及筛选继续对应原日期，不将今日完成状态标成昨日记录。
  page.selectFilter({ currentTarget: { dataset: { id: 'all' } } });
  assert.equal(page.data.rows[0].done, true);
  const requestedDates = [];
  api.call = async (action, { date }) => {
    assert.equal(action, 'snapshot');
    requestedDates.push(date);
    return { home, date, actorId: 'owner', day: null, requests: [], messages: [] };
  };
  await page.onPullDownRefresh();
  assert.equal(page._snapshot.date, '2026-10-27');
  assert.equal(page.data.rows[0].done, false);
  assert.equal(page.data.sharedTaskId, id);
  assert.equal(page._sharedTask, null);
  assert.equal(requestedDates.at(-1), '2026-10-27');
  assert.deepEqual(positions, ['#task-' + id]);
});
