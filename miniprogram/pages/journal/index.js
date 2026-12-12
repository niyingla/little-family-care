const api = require('../../utils/client');
const { instrumentPage, createActivityLogger } = require('../../utils/activity-client');

/**
 * 比较当前选中的测量与紧邻的上一次测量。
 * @param {object[]} bars 按时间正序排列的单一指标测量，缺测值已剔除。
 * @param {number} position 选中的柱子下标，空数组时为 -1。
 * @param {string} unit 指标单位 cm 或 kg。
 * @returns {object} 日期、数值、选中位置及和前一次测量的变化。
 */
function selectedMeasurement(bars, position, unit) {
  const current = bars[position] || null;
  const previous = bars[position - 1];
  // 首次记录不与零作比较，避免出现虚假的身高或体重增长。
  if (!previous) return { current, position, change: bars.length > 1 ? '最早一笔' : '' };
  // 体重精度到克，差值先舍入，避免浮点尾差造成错误的增减提示。
  const delta = Number((current.value - previous.value).toFixed(3));
  const change =
    delta === 0 ? '与上次相同' : '比上次 ' + (delta > 0 ? '+' : '') + delta + ' ' + unit;
  return { current, position, change };
}

/**
 * 同一指标默认显示最近一次真实测量，图形按实际量值等比例显示。
 * @param {object} trends 两条独立的倒序测量列表。
 * @returns {object[]} 身高、体重近期记录及相对上次的变化。
 */
function trendCards(trends) {
  return [
    ['height', '身高', 'cm'],
    ['weight', '体重', 'kg'],
  ].map(([id, label, unit]) => {
    const samples = trends[id] || [];
    // 比例以本指标最大值为准，顺序由旧到新，不改变原始记录。
    const max = Math.max(1, ...samples.map((s) => s.value));
    const bars = samples
      .slice()
      .reverse()
      .map((s, position) => ({ ...s, position, size: Math.round((s.value / max) * 100) }));
    return { id, label, unit, bars, ...selectedMeasurement(bars, bars.length - 1, unit) };
  });
}

Page(
  instrumentPage({
    data: {
      view: 'growth',
      entries: [],
      trends: [],
      today: '',
      babyName: '',
      birthDate: '',
      cursor: '',
      loading: false,
      busy: false,
      editing: false,
      error: '',
      draft: {},
    },
    /**
     * @param {object} event 当前指标与柱子位置，范围以已加载的测量为限。
     * @returns {void} 本地切换查看，不发起额外请求，也不改变另一项测量。
     */
    pickMeasurement(event) {
      const { metric, position } = event.currentTarget.dataset;
      const index = Number(position);
      const card = this.data.trends.find((item) => item.id === metric);
      // 身高和体重不要求同时记录，两条趋势的下标不能互用。
      if (!Number.isInteger(index) || !card?.bars[index]) return;
      const selected = selectedMeasurement(card.bars, index, card.unit);
      // 只替换当前指标的展示，保留同一张卡片的原始记录。
      this.setData({
        trends: this.data.trends.map((item) => (item === card ? { ...card, ...selected } : item)),
      });
    },
    /**
     * @param {object} query 仅接受宝宝编号，不从跳转参数读取家庭身份。
     * @returns {Promise<void>} 根据入口载入对应时间轴，并在当前页显示错误。
     */
    onLoad(query) {
      // 直接打开旧页面地址也不能跳过首页，或通过 query 触发登录。
      if (!api.hasFamilySession() && !api.hasReviewSession()) {
        this._closed = true;
        wx.reLaunch({ url: '/pages/index/index' });
        return;
      }
      // 家庭回忆不限定宝宝，身份由服务端会话提供。
      this._babyId = query.babyId || '';
      let view = 'growth';
      this._mode = 'measurements';
      // @media-begin
      view = this._babyId ? 'growth' : 'memories';
      this._mode = view;
      // @media-end
      if (!this._babyId && view === 'growth') {
        this._closed = true;
        wx.reLaunch({ url: '/pages/index/index' });
        return;
      }
      this.setData({ view });
      wx.setNavigationBarTitle({ title: this._babyId ? '成长时间轴' : '家庭回忆' });
      this._activity = createActivityLogger(
        (data) => api.call('recordActivity', data),
        () => !api.isDemo() && !this._closed
      );
      this.recordActivity({ kind: 'page_view', view });
      return this.loadJournal();
    },
    /** @param {object} event 仅含白名单动作名和视图。 */
    recordActivity(event) {
      this._activity?.record(event);
    },
    onHide() {
      void this._activity?.flush();
    },
    onUnload() {
      // 阻止下载后的图片在其他页面弹出。
      this._closed = true;
      this._observer?.disconnect();
      this._activity?.stop();
    },
    async onPullDownRefresh() {
      try {
        await this.loadJournal();
      } finally {
        wx.stopPullDownRefresh();
      }
    },
    loadEarlier() {
      return this.loadJournal(true);
    },
    /** @param {object} error 登录失效时清理当前家庭内容，其他失败保留草稿。 */
    showFailure(error) {
      if (this._closed) return;
      if (error.code === 'REVIEW_SESSION_EXPIRED' || /无权访问这个家庭/.test(error.message)) {
        // 失去权限后立即停掉图片观察、行为队列和已在途的回调。
        this._closed = true;
        this._observer?.disconnect();
        this._activity?.stop();
        this.setData({
          entries: [],
          trends: [],
          draft: {},
          editing: false,
          babyName: '',
          birthDate: '',
          cursor: '',
        });
        wx.reLaunch({
          url:
            error.code === 'REVIEW_SESSION_EXPIRED' ? '/pages/review/index' : '/pages/index/index',
        });
        return;
      }
      this.setData({ error: error.message || '记录暂时无法加载，请下拉刷新' });
    },
    /**
     * 加载当前页或更早一页，并在渲染后开始观察可见照片。
     * @param {boolean} more 仅在用户手动翻页时追加。
     * @returns {Promise<void>} 失败时不移动原游标。
     */
    async loadJournal(more = false) {
      if (this.data.loading || this.data.busy || this._closed) return;
      // 连点“更早的记录”不能从第一页重复插入。
      if (more && !this.data.cursor) return;
      this.setData({ loading: true, error: '' });
      try {
        const result = await api.call('familyJournal', {
          mode: this._mode,
          babyId: this._babyId,
          cursor: more ? this.data.cursor : '',
        });
        if (this._closed) return;
        // 新增、删除或下拉刷新都从首屏重建，只有主动翻页才追加。
        const entries = more ? this.data.entries.concat(result.entries) : result.entries;
        this.setData({
          entries,
          today: result.today,
          babyName: result.babyName,
          birthDate: result.birthDate,
          trends: this._babyId ? trendCards(result.trends) : [],
          cursor: result.nextCursor,
        });
        // @media-begin
        // 只在图片进入视口后下载，浏览文字不应启动整段相册请求。
        this._observer?.disconnect();
        wx.nextTick(() => this.observePhotos());
        // @media-end
      } catch (error) {
        this.showFailure(error);
      } finally {
        if (!this._closed) this.setData({ loading: false });
      }
    },
    // @media-begin
    /** 只观察已渲染的照片条目，旧页回调不得覆盖新数据。 */
    observePhotos() {
      if (
        this._closed ||
        !this.data.entries.some((item) => item.kind === 'photo') ||
        !wx.createIntersectionObserver
      )
        return;
      // 同一条动态可能在刷新后移位，观察回调必须绑定本批数据。
      const observer = wx.createIntersectionObserver(this, { observeAll: true });
      this._observer = observer;
      observer.relativeToViewport({ bottom: 100 }).observe('.journal-photo', (entry) => {
        if (observer !== this._observer || this._closed) return;
        const index = Number(entry.dataset.index);
        const item = this.data.entries[index];
        if (!item || item.id !== entry.dataset.id) return;
        // 离开视口后清空本地路径，避免缓存淘汰时指向已删除的临时文件。
        if (entry.intersectionRatio > 0 && !item.cover) void this.loadThumb(index, item);
        else if (!entry.intersectionRatio && item.cover)
          this.setData({ ['entries[' + index + '].cover']: '' });
      });
    },
    /**
     * 照片元数据仍经墙帖权限校验。
     * @param {string} id 时间轴引用的动态编号。
     * @returns {Promise<string[]>} 最新签名链接，原动态已删除时拒绝使用下一篇。
     */
    async photoUrls(id) {
      // 游标所指动态删除后，墙接口会跳过它并返回下一篇。
      const result = await api.call('listPhotoPosts', { cursor: id, limit: 1 });
      const post = result.posts.find((item) => item.id === id);
      if (!post?.photos.length) throw Error('照片已删除或不可查看，请下拉刷新');
      return post.photos.map((photo) => photo.photoUrl);
    },
    /**
     * @param {number} index 页面条目位置。
     * @param {object} item 已确认进入视口的照片。
     * @returns {Promise<void>} 缩略图失败仍保留点击查看入口。
     */
    async loadThumb(index, item) {
      try {
        const urls = await this.photoUrls(item.id);
        const cover = await api.loadPrivateImage(urls[0]);
        // 刷新或删除可能改变下标，必须核对动态编号。
        if (!this._closed && cover && this.data.entries[index]?.id === item.id)
          this.setData({ ['entries[' + index + '].cover']: cover });
      } catch (error) {
        if (error.code === 'REVIEW_SESSION_EXPIRED' || /无权访问这个家庭/.test(error.message))
          this.showFailure(error);
      }
    },
    /**
     * @param {object} event 所选动态编号，逐次校验图片归属。
     * @returns {Promise<void>} 组图下载完整才预览，失败保留时间轴。
     */
    async previewMemory(event) {
      if (this._previewing) return;
      this._previewing = true;
      try {
        // 沿用照片墙的整组缓存保护，避免九图尚未下载完首张就被清理。
        const urls = await api.loadPrivateImages(
          await this.photoUrls(event.currentTarget.dataset.id)
        );
        if (!this._closed) await wx.previewImage({ urls, current: urls[0] });
      } catch (error) {
        this.showFailure(error);
      } finally {
        this._previewing = false;
      }
    },
    // @media-end
    /** 收起保留草稿，首次记录默认选北京时间今天。 */
    toggleGrowthForm() {
      if (!this.data.busy)
        this.setData({
          editing: !this.data.editing,
          draft: this.data.draft.date
            ? this.data.draft
            : { date: this.data.today, height: '', weight: '' },
        });
    },
    /** @param {object} event 仅使用本页的日期、测量值或正文控件。 */
    editGrowth(event) {
      const field = event.currentTarget.dataset.field;
      const fields = ['date', 'height', 'weight'];
      // @media-begin
      fields.push('note');
      // @media-end
      if (!this.data.busy && fields.includes(field))
        this.setData({ ['draft.' + field]: event.detail.value });
    },
    saveGrowth() {
      const { date, height, weight } = this.data.draft;
      const input = { date, height, weight, babyId: this._babyId };
      // @media-begin
      input.note = this.data.draft.note || '';
      // @media-end
      return this.changeGrowth('addGrowth', input);
    },
    /**
     * @param {object} event 由记录人或管理员点击的行。
     * @returns {Promise<void>} 确认删除后刷新，取消不影响本地草稿。
     */
    async removeGrowth(event) {
      const answer = await wx.showModal({
        title: '删除这条成长记录？',
        content: '删除后不会再计入成长趋势。',
      });
      if (answer.confirm)
        await this.changeGrowth('deleteGrowth', { id: event.currentTarget.dataset.id });
    },
    /**
     * @param {string} action 新增或删除成长记录。
     * @param {object} data 当前表单或删除目标。
     * @returns {Promise<void>} 写成功后重新计算趋势，不重复发送写请求。
     */
    async changeGrowth(action, data) {
      if (this.data.busy || this.data.loading || this._closed) return;
      this.setData({ busy: true, error: '' });
      try {
        const result = await api.call(action, data);
        if (this._closed) return;
        // 写入成功才清草稿，失败时让家人能原地修改。
        if (action === 'addGrowth') this.setData({ editing: false, draft: {} });
        wx.showToast({ title: result.message, icon: 'none' });
      } catch (error) {
        this.showFailure(error);
        return;
      } finally {
        if (!this._closed) this.setData({ busy: false });
      }
      await this.loadJournal();
    },
  })
);
