const { readSharedTask } = require('../../../utils/task-feedback');
const {
  readSharedPhoto,
  sharePhotoCard,
  isLocalPhotoCover,
} = require('../../../utils/photo-sharing');
const api = require('../../../utils/client');
module.exports = {
  /**
   * 为用户主动分享的照片动态准备第一张照片作为微信聊天卡片封面。
   * @param {string} id 分享按钮关联的动态ID，必须属于当前列表或刚刚发布的动态。
   * @returns {object} 含定位路径和本地封面；读取失败或超时时使用通用封面。
   */
  buildWallShareCard(id) {
    const postId = readSharedPhoto({ post: id });
    // 未授权页面与本地示例只生成通用卡片，按钮参数不能指定任何图片路径。
    if (!postId || this.data.gate || this.data.demo) return sharePhotoCard('');
    const post = this.data.wallPosts.find((item) => item.id === postId);
    const justPublished = this.data.wallPublishedId === postId;
    if (!post && !justPublished) return sharePhotoCard('');
    const card = sharePhotoCard(postId);
    // 只取索引零，没加载完时也不把第二张照片冒充首图。
    const local = post?.localImages?.[0] || (justPublished && this.data.wallPublishedCover);
    if (isLocalPhotoCover(local)) return { ...card, imageUrl: local };
    const firstUrl = post?.photos[0]?.photoUrl;
    if (!firstUrl) return card;
    const reviewMode = this.data.reviewMode;
    return {
      ...card,
      // 微信等待异步封面期间保留通用图，下载使用已有成员鉴权的私有图片入口。
      promise: api
        .loadPrivateImage(firstUrl)
        .then(async (source) => {
          // 直连 HTTPS 的图片加载器可能返回短链，先由微信读取成本地文件。
          const imageUrl = isLocalPhotoCover(source)
            ? source
            : (await wx.getImageInfo({ src: source })).path;
          // 下载期间删帖、退出家庭或切换审核身份时，不使用之前请求的图片。
          const current = this.data.wallPosts.find((item) => item.id === postId);
          if (
            !isLocalPhotoCover(imageUrl) ||
            this._unloaded ||
            this.data.gate ||
            this.data.demo ||
            this.data.reviewMode !== reviewMode ||
            current?.photos[0]?.photoUrl !== firstUrl
          )
            return card;
          return { ...card, imageUrl };
        })
        .catch(() => card),
    };
  },

  /**
   * 暂存照片分享定位，登录和成员校验完成之前不请求动态资料。
   * @param {object} query 微信进入参数，仅照片ID参与定位，不传递身份。
   * @returns {void} 格式无效时忽略；同一卡片优先处理照片定位。
   */
  receiveSharedPhoto(query) {
    this._sharedPhoto = readSharedPhoto(query);
    // 同一入口不能同时切到历史事项和照片墙，照片卡片只消费自己的定位。
    if (this._sharedPhoto) this._sharedTask = null;
  },
  /**
   * 读取分享的单篇动态，沿服务端原游标查询从而兼容较早历史。
   * @returns {Promise<void>} 成功定位；失败保留重试目标，删除和无权不展示其他动态。
   */
  async openSharedPhoto() {
    // 分享链接不等于邀请；必须已有可信家庭快照和当前成员权限。
    if (!this._sharedPhoto || this.data.gate || this.data.demo || !this._snapshot) return;
    if (this.data.busy || this.data.refreshing || this.data.wallLoading) return;
    const id = this._sharedPhoto;
    this.preparePhotoWall();
    const generation = this._wallGeneration;
    // 撤下上一页动态，不能在加载或失败时把别的照片当成本次分享。
    this.setData({
      wallPosts: [],
      wallCursor: '',
      wallLoading: true,
      wallNotice: '正在打开家人分享的照片…',
    });
    const active = () =>
      generation === this._wallGeneration &&
      this.data.view === 'photos' &&
      !this.data.gate &&
      this._sharedPhoto === id;
    try {
      // cursor指向目标节点，服务端重新校验当前成员及节点所属家庭。
      const result = await api.call('listPhotoPosts', { cursor: id, limit: 1 });
      if (!active()) return;
      const post = result.posts.find((item) => item.id === id);
      // 已删除节点查询可能继续返回下一条，必须核对ID，不能显示无关照片。
      if (!post) {
        this._sharedPhoto = null;
        this.setData({ wallNotice: '这篇动态已删除或暂不可查看，请联系分享给你的家人。' });
        return;
      }
      this.displaySharedPhoto(post);
      this._sharedPhoto = null;
      this.setData({ sharedPhotoId: id, wallNotice: '家人分享的小美好 ♡' });
      // 文字与网格占位渲染完成后再定位，图片仍走视口下载队列。
      wx.nextTick(() => {
        if (generation === this._wallGeneration && this.data.view === 'photos' && !this.data.gate)
          wx.pageScrollTo({ selector: '#photo-' + id, duration: 250 });
      });
    } catch (error) {
      if (!active()) return;
      // 无权时立即收回页面展示；网络失败保留定位，用户可下拉重试。
      if (/无权/.test(error.message || '')) this.setData({ gate: true });
      this.setData({ wallNotice: '照片暂不可查看，请下拉刷新重试。' });
    } finally {
      // 用户已切页时不能释放另一页加载锁或重新弹出照片。
      if (generation === this._wallGeneration) this.setData({ wallLoading: false });
    }
  },
  /**
   * 保存分享定位信息，必须等成员身份确认后才能读取具体事项。
   * @param {object} query 微信进入参数，任务ID及日期均需格式校验。
   * @returns {void} 不发出额外数据请求，不改变家庭访问权限。
   */
  receiveSharedTask(query) {
    this._sharedTask = readSharedTask(query, this.data.today);
  },
  /**
   * 加载卡片对应日期，成功后才消费定位目标和滚动到事项。
   * @returns {Promise<void>} 加载失败时保留原日期页面和定位目标，允许下拉重试。
   */
  async openSharedTask() {
    // 未加入或快照尚未读取时只保留目标，不额外请求家庭资料。
    if (!this._sharedTask || this.data.gate || this.data.demo || !this._snapshot) return;
    // 不改变正在执行的业务或刷新目标，避免并发请求消费尚未加载的卡片。
    if (this.data.refreshing || this.data.busy) return;
    const request = this._sharedTask;
    const task = this._snapshot.home.tasks.find((item) => item.id === request.id);
    // 只在已授权的家庭快照中查找；卡片不能指向其他家庭或创建前的日期。
    if (!task || request.date < this._snapshot.home.createdDate) {
      this._sharedTask = null;
      this.setData({ sharedTaskNotice: '这张卡片中的事项暂不可查看，请联系分享给你的家人。' });
      return;
    }
    // 目标先交给刷新请求，日期和清单必须在成功后一起切换。
    const target = {
      view: request.date === this.data.today ? 'today' : 'history',
      date: request.date,
      scope: task.scope || 'baby',
      selectedBaby: task.babyId || 'all',
      filter: 'all',
    };
    // 加载提示不改变原日期，失败时仍可使用此前已授权的清单和表单。
    this.setData({
      sharedTaskId: '',
      sharedTaskNotice: '正在打开家人分享的事项…',
    });
    const refreshed = await this.refresh(false, target);
    // refresh不再以“未抛异常”代表成功；只有目标日期的快照能确认定位结果。
    if (!refreshed || !this._snapshot || this._snapshot.date !== request.date) {
      this.setData({ sharedTaskNotice: '事项暂未加载，请下拉刷新重试。' });
      return;
    }
    this._sharedTask = null;
    // 已成功读取且没有该任务是终态；连接失败不会走到这里消费重试目标。
    if (!this.data.rows.some((row) => row.id === request.id)) {
      this.setData({ sharedTaskNotice: '这一天没有安排这件事项，可能已调整或停止重复。' });
      return;
    }
    // 日期和任务都得到确认后才高亮，避免相同ID的其他日期行被误定位。
    this.setData({ sharedTaskId: request.id, sharedTaskNotice: '家人提醒你看看这件小事 ♡' });
    // 页面渲染后再定位；旧卡片进入只读历史，不能通过分享补写过去完成状态。
    wx.nextTick(() => wx.pageScrollTo({ selector: '#task-' + request.id, duration: 250 }));
  },
};
