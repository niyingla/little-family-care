const d = require('../../../utils/domain');
const api = require('../../../utils/client');

/**
 * 按指定日期重建全家当月的计划，避免把每一天当成独立网络请求。
 * @param {object} home 已授权的家庭快照。
 * @param {string} date 选中的公历日期。
 * @param {object[]} birthdays 已换算到当月的生日。
 * @returns {object} 周一起始的网格与当日安排，不将计划标记为已完成。
 */
function buildMonth(home, date, birthdays) {
  const month = date.slice(0, 7),
    first = month + '-01';
  const cells = Array.from({ length: d.weekday(first) - 1 }, (_, i) => ({
    date: 'space' + i,
    blank: true,
  }));
  let agenda = [];
  // 编辑和停用的生效边界沿用每日清单逻辑，不按今天的版本推算整月。
  for (let day = first; day.startsWith(month); day = d.addDays(day, 1)) {
    const rows = d.rowsForDate(home, null, day);
    const celebrations = birthdays.filter((event) => event.date === day);
    cells.push({
      date: day,
      n: Number(day.slice(8)),
      count: rows.length,
      birthday: celebrations.length > 0,
    });
    if (day === date)
      agenda = [
        ...celebrations.map((item, index) => ({
          key: 'birthday-' + index,
          title: item.name + '的生日',
          time: '生日',
          special: true,
        })),
        ...rows.map((item) => ({
          key: 'task-' + item.id,
          scope: item.scope,
          babyId: item.babyId || '',
          title: item.title,
          time: item.executionTime || '未定',
          subject: item.subjectName,
          person: item.assigneeName,
        })),
      ];
  }
  // 选择器继续使用标准年月，界面按中文日期展示。
  const monthLabel = month.slice(0, 4) + '年' + Number(month.slice(5)) + '月';
  return { month, monthLabel, date, cells, agenda };
}

module.exports = {
  /** 展开或收起家庭月历，初次默认使用当前列表的日期。 */
  toggleCalendar() {
    if (this.data.calendarOpen) {
      this.setData({ calendarOpen: false });
      return;
    }
    this.setData({ calendarOpen: true });
    return this.showMonth(this.data.date);
  },
  /**
   * 移到相邻月份，或由原生日期选择器定位。
   * @param {object} event detail.value 为年月或 dataset.step 为方向。
   * @returns {Promise<void>} 月份无效时不改变当前日历。
   */
  async moveMonth(event) {
    const step = Number(event.currentTarget.dataset.step);
    const month = this.data.calendar.month;
    // 先锚定月初，保证31号也能切进二月。
    const date = step
      ? (step < 0 ? d.addDays(month + '-01', -1) : d.addDays(month + '-01', 32)).slice(0, 7) + '-01'
      : event.detail.value + '-01';
    if (d.validDate(date) && date >= '1900-01-01' && date <= '2100-12-31')
      await this.showMonth(date);
  },
  /** @param {object} event 选中的格子，空白占位不参与选日。 */
  pickCalendarDay(event) {
    const date = event.currentTarget.dataset.date;
    if (d.validDate(date)) this.paintCalendar(date);
  },
  /** @param {string} date 可选新日期，轮询时保留当前选日。 */
  paintCalendar(date = this.data.calendar?.date) {
    // 家庭资料刷新时重算本地计划，日历不修改历史页自身的日期。
    if (this._snapshot && this.data.calendarOpen && date)
      this.setData({ calendar: buildMonth(this._snapshot.home, date, this._birthdays || []) });
  },
  /**
   * 切月时先画事项，再补充公农历生日。
   * @param {string} date 选中的月内日期。
   * @returns {Promise<void>} 连续翻月只允许最后一次请求回写。
   */
  async showMonth(date) {
    if (!this._snapshot) return;
    // 快速翻月时不能让旧响应覆盖新月的生日或清空其加载提示。
    const request = (this._calendarSeq || 0) + 1;
    this._calendarSeq = request;
    this._birthdays = [];
    this.paintCalendar(date);
    this.setData({ calendarError: '', calendarPending: !this.data.demo });
    if (this.data.demo) return;
    try {
      const result = await api.call('calendarBirthdays', { month: date.slice(0, 7) });
      if (request !== this._calendarSeq || this.data.gate) return;
      this._birthdays = result.events;
      this.paintCalendar();
    } catch (error) {
      if (request === this._calendarSeq && !this.handleReviewSessionError(error))
        this.setData({ calendarError: '生日加载失败，点此重试' });
    } finally {
      if (request === this._calendarSeq) this.setData({ calendarPending: false });
    }
  },
  retryMonth() {
    return this.showMonth(this.data.calendar.date);
  },
  /**
   * 打开选中事项所属的当日执行清单，使用真实快照确认完成情况。
   * @param {object} event 行的 key 仅用于匹配当前日程，不直接接受外部宝宝 ID。
   * @returns {Promise<void>} 未来安排、生日、过期点击不切页，读取失败保留原日历。
   */
  async openAgendaHistory(event) {
    const { calendar, today, calendarOpen, busy } = this.data;
    if (!calendarOpen || !calendar || calendar.date > today || busy) return;
    const { date } = calendar;
    const key = event.currentTarget.dataset.key;
    // 日历同时展示不同分类，目标日期和宝宝必须来自同一条安排。
    const selected = calendar.agenda.find((row) => row.key === key);
    if (!selected || selected.special) return;
    const generation = this._navigationVersion;
    if (this._refreshPromise) await this._refreshPromise;
    // 等待期间如果用户翻月或切页，不允许旧响应夺回焦点。
    if (
      this._unloaded ||
      this.data.gate ||
      generation !== this._navigationVersion ||
      !this.data.calendarOpen ||
      this.data.calendar?.date !== date
    )
      return;
    await this.refresh(false, {
      view: 'history',
      date,
      scope: selected.scope,
      selectedBaby: selected.babyId || 'all',
      filter: 'all',
      calendarOpen: false,
    });
  },
  /** 新建指定日的一次性安排，仍复用现有表单的校验和保存。 */
  addCalendarTask() {
    const date = this.data.calendar.date;
    if (date < this.data.today || this.data.busy) return;
    // 全家日历可以为两类事项建计划，当前分类作为默认值。
    this.openTask();
    if (this.data.modal === 'task')
      this.setData({ 'form.startDate': date, 'form.frequency': 'once' });
  },
};
