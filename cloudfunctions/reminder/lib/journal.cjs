const d = require('./domain');
const { birthdayOccurrences } = require('./birthdays.cjs');
const check = (ok, message) => {
  if (!ok) throw new Error(message);
};
const sources = { photo: 'care_photo_posts', growth: 'care_growth' };
const PAGE_SIZE = 12;

/**
 * 把厘米和千克输入转换成整数，防止空值被写成零。
 * @param {string|number} raw 可空的十进制输入。
 * @param {number} scale 身高乘10，体重乘1000。
 * @param {number} max 允许的存储单位上限。
 * @returns {number|undefined} 毫米或克，超界和过多小数位均拒绝。
 */
function measurement(raw, scale, max) {
  if (raw === undefined || raw === '') return undefined;
  const height = scale === 10;
  // 禁止科学计数和隐式数组转换，空白与零不能冒充一次测量。
  const valid = height ? /^\d{1,3}(\.\d)?$/ : /^\d{1,3}(\.\d{1,3})?$/;
  const value = Math.round(Number(raw) * scale);
  check(
    ['string', 'number'].includes(typeof raw) &&
      valid.test(String(raw)) &&
      value > 0 &&
      value <= max,
    height
      ? '身高请填0至300厘米之间的正数，最多1位小数'
      : '体重请填0至500千克之间的正数，最多3位小数'
  );
  return value;
}

/**
 * 按北京时间组织日期。完成照沿用任务当天，普通照片采用发布日。
 * @param {object} row 已授权的照片或测量索引。
 * @param {string} kind photo 或 growth。
 * @returns {object} 附稳定排序键的轻量索引。
 */
function dated(row, kind) {
  const date = row.date || d.chinaDate(row.createdAt);
  // 同一毫秒多条记录也有确定次序，新增记录不挤乱翻页边界。
  return { ...row, kind, date, key: [date, row.createdAt, kind, row.id].join('|') };
}

/**
 * 组装成长与日历动作，复用既有会话、时钟和权限。
 * @param {object} repo 当前正式或审核仓库。
 * @param {object} options 提供服务端时钟、标识生成、可信身份及成员检查。
 * @returns {object} 仅开放四个只读或事务写入动作。
 */
function createJournal(repo, { now, randomId, uid, readMember }) {
  /**
   * 汇总家人公农历生日和宝宝公历生日。
   * @param {string} openid 可信微信身份。
   * @param {object} data month 为 YYYY-MM。
   * @returns {Promise<object>} 所选月份的生日，拒绝不支持的年份。
   */
  async function calendarBirthdays(openid, { month }) {
    const home = await readMember(openid);
    check(
      typeof month === 'string' &&
        d.validDate(month + '-01') &&
        month >= '1900-01' &&
        month <= '2100-12',
      '月份超出日历范围'
    );
    const events = [];
    for (const member of home.members.filter((m) => m.active && m.birthday)) {
      // 与三天前提醒共用农历、闰月及月底策略。
      for (const occurrence of birthdayOccurrences(member, month + '-01')) {
        if (occurrence.date.startsWith(month))
          events.push({ date: occurrence.date, name: member.name });
      }
    }
    for (const baby of home.babies) {
      if (!baby.birthDate || baby.birthDate.slice(5, 7) !== month.slice(5)) continue;
      let date = month + baby.birthDate.slice(7);
      if (!d.validDate(date)) date = month + '-28';
      if (date >= baby.birthDate) events.push({ date, name: baby.name });
    }
    return { events };
  }

  /**
   * 新增一次测量或文字里程碑，可补记出生后的往事。
   * @param {string} openid 由认证入口确定的记录人。
   * @param {object} data babyId、date 和可选 height、weight、note。
   * @returns {Promise<object>} 新记录编号，日期非法或无有效内容时回滚。
   */
  async function addGrowth(openid, data) {
    const actor = uid(openid),
      createdAt = now();
    return repo.transaction(async (tx) => {
      const home = await tx.get('care_home', 'home');
      const member = d.assertMember(home, actor);
      const baby = home.babies.find((b) => b.id === data.babyId);
      check(baby, '请选择家里的宝宝');
      // 可以补记建立家庭之前的事件，不允许未来日期或早于已知出生日期。
      check(
        typeof data.date === 'string' &&
          d.validDate(data.date) &&
          data.date >= (baby.birthDate || '1900-01-01') &&
          data.date <= d.chinaDate(createdAt),
        '请选择出生后至今天的日期'
      );
      const heightMm = measurement(data.height, 10, 3000),
        weightG = measurement(data.weight, 1000, 500000);
      check(data.note === undefined || typeof data.note === 'string', '成长小记不正确');
      const note = (data.note || '').trim();
      check(
        [...note].length <= 200 && (note || heightMm || weightG),
        '至少填写一项，成长小记最多200字'
      );
      const id = randomId();
      // 仅保留提供过的测量项，趋势会分别寻找最近一次有效值。
      await tx.put('care_growth', id, {
        id,
        ownerId: home.ownerId,
        babyId: baby.id,
        authorId: actor,
        authorName: member.name,
        date: data.date,
        ...(heightMm ? { heightMm } : {}),
        ...(weightG ? { weightG } : {}),
        note,
        createdAt,
        deletedAt: '',
      });
      return { id, message: '已记下成长的这一刻' };
    });
  }

  /**
   * 撤下填写错误的记录，照片仍由原动态的权限管理。
   * @param {string} openid 可信身份。
   * @param {object} data id 对应单条成长记录。
   * @returns {Promise<object>} 本人或管理员删除结果，跨家庭拒绝。
   */
  async function deleteGrowth(openid, { id }) {
    const actor = uid(openid);
    check(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id), '记录编号不正确');
    return repo.transaction(async (tx) => {
      const home = await tx.get('care_home', 'home');
      d.assertMember(home, actor);
      const row = await tx.get('care_growth', id);
      // 角色取自当前家庭，不能依赖客户端显示的按钮状态。
      check(
        row && row.ownerId === home.ownerId && (row.authorId === actor || actor === home.ownerId),
        '仅记录人或管理员可删除'
      );
      if (!row.deletedAt)
        await tx.put('care_growth', id, { ...row, deletedAt: now(), deletedBy: actor });
      return { message: '已删除这条成长记录' };
    });
  }

  /**
   * 获取用于排序的候选，不查图片原字节。
   * @param {string} kind 受控记录种类。
   * @param {string} ownerId 当前家庭的管理员标识。
   * @param {string} babyId 空串代表全家。
   * @returns {Promise<object[]>} 过滤软删除后的索引。
   */
  async function indexRows(kind, ownerId, babyId) {
    const collection = sources[kind];
    // 正式关系库只取索引字段。文件版走原仓库的等值筛选接口。
    const rows = repo.journalRows
      ? await repo.journalRows(collection, ownerId, babyId)
      : await repo.list(collection, { ownerId, ...(babyId ? { babyId } : {}) }, 10000);
    return rows.filter((r) => !r.deletedAt).map((r) => dated(r, kind));
  }

  /**
   * 将动态和测量整理为同一条时间轴。
   * @param {string} openid 可信身份。
   * @param {object} data mode 为 growth、measurements 或 memories，成长必选 babyId，可带 cursor。
   * @returns {Promise<object>} 按日期倒序的一页、最近测量和下一页游标。
   */
  async function familyJournal(openid, { mode, babyId = '', cursor = '' }) {
    const home = await readMember(openid),
      actor = uid(openid),
      today = d.chinaDate(now());
    const baby = home.babies.find((b) => b.id === babyId);
    check(['growth', 'measurements', 'memories'].includes(mode), '未知记录范围');
    check(baby || (mode === 'memories' && babyId === ''), '请选择家里的宝宝');
    check(typeof cursor === 'string' && cursor.length <= 128, '翻页参数不正确');
    const growth = await indexRows('growth', home.ownerId, babyId);
    // 数值时间轴不读取相册索引，也不把文字里程碑或照片送到客户端。
    const numeric = mode === 'measurements';
    const photos = numeric ? [] : await indexRows('photo', home.ownerId, babyId);
    const items = [...growth, ...photos]
      .filter((row) =>
        numeric
          ? row.heightMm > 0 || row.weightG > 0
          : mode === 'growth' || (row.date < today && row.date.slice(5) === today.slice(5))
      )
      .sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
    // 那年今日先在所有年份匹配，再分页，不能只检查墙上已显示的几篇。
    const page = items.filter((row) => !cursor || row.key < cursor).slice(0, PAGE_SIZE + 1);
    const entries = [],
      visible = page.slice(0, PAGE_SIZE);
    const detail = new Map();
    // 关系库只为命中的一页取摘要，两类记录分开查询，时间相同也不串行。
    if (repo.journalRows) {
      for (const [kind, collection] of Object.entries(sources)) {
        const ids = visible.filter((r) => r.kind === kind).map((r) => r.id);
        if (!ids.length) continue;
        for (const item of await repo.journalRows(collection, home.ownerId, babyId, ids))
          detail.set(kind + item.id, item);
      }
    }
    for (const row of visible) {
      const item = repo.journalRows ? detail.get(row.kind + row.id) : row;
      if (!item || item.deletedAt || item.ownerId !== home.ownerId || item.babyId !== row.babyId)
        continue;
      const subject = home.babies.find((b) => b.id === item.babyId);
      const summary = {
        kind: row.kind,
        id: item.id,
        date: row.date,
        author: item.authorName,
        name: subject?.name || '家庭日常',
        age: d.babyAgeLabel(subject?.birthDate, row.date),
      };
      // 预览通过照片墙重新鉴权，列表不下发原始文件标识和完整评论。
      entries.push(
        row.kind === 'photo'
          ? { ...summary, text: item.text, count: item.photoCount ?? item.photoIds.length }
          : {
              ...summary,
              ...(numeric ? {} : { text: item.note }),
              height: item.heightMm ? item.heightMm / 10 : '',
              weight: item.weightG ? item.weightG / 1000 : '',
              // 数值界面不能连带删除看不见的旧图文说明。
              canDelete:
                (!numeric || !item.note) && (item.authorId === actor || actor === home.ownerId),
            }
      );
    }
    const trends = {};
    if (mode === 'growth' || numeric) {
      for (const [field, key, scale] of [
        ['heightMm', 'height', 10],
        ['weightG', 'weight', 1000],
      ]) {
        trends[key] = items
          .filter((r) => r.kind === 'growth' && r[field] > 0)
          .slice(0, 8)
          .map((r) => ({ date: r.date, value: r[field] / scale }));
      }
    }
    return {
      today,
      babyName: baby?.name || '',
      birthDate: baby?.birthDate || '',
      entries,
      trends,
      nextCursor: page.length > PAGE_SIZE ? page[PAGE_SIZE - 1].key : '',
    };
  }
  return { calendarBirthdays, addGrowth, deleteGrowth, familyJournal };
}
module.exports = { createJournal };
