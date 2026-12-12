const d = require('../../utils/domain');
const api = require('../../utils/client');
const { CONNECTION_ERROR } = require('../../utils/transport');
const EMPTY_TASK = require('../../utils/forms').emptyTask;
const timeline = require('./controllers/timeline');
const tasks = require('./controllers/tasks');
const family = require('./controllers/family');
const invitations = require('./controllers/invitations');
const following = require('./controllers/following');
const birthdays = require('./controllers/birthdays');
const calendar = require('./controllers/calendar');
const review = require('./controllers/review');
// @media-begin
const completionPhotos = require('./controllers/completion-photos');
const sharing = require('./controllers/sharing');
const photoWall = require('./controllers/photo-wall');
const comments = require('./controllers/comments');
const { shareTaskCard } = require('../../utils/task-feedback');
// @media-end
const { createActivityLogger, instrumentPage } = require('../../utils/activity-client');
const STARTUP_RETRY_DELAY_MS = 800;

Page(
  instrumentPage({
    ...timeline,
    ...tasks,
    ...family,
    ...invitations,
    ...following,
    ...birthdays,
    ...calendar,
    // @media-begin
    ...completionPhotos,
    ...sharing,
    ...photoWall,
    ...comments,
    // @media-end
    ...review,
    data: {
      ready: false,
      cloudConfigured: false,
      demo: false,
      reviewMode: false,
      gate: true,
      view: 'today',
      scope: 'baby',
      filter: 'all',
      selectedBaby: 'all',
      today: d.chinaDate(new Date()),
      date: d.chinaDate(new Date()),
      rows: [],
      events: [],
      babies: [],
      members: [],
      requests: [],
      messages: [],
      taskList: [],
      doneCount: 0,
      total: 0,
      progress: 0,
      owner: false,
      busy: false,
      refreshing: false,
      timelinePending: false,
      error: '',
      sharedTaskId: '',
      sharedTaskNotice: '',
      sharedPhotoId: '',
      wallPublishedId: '',
      wallPublishedCover: '',
      modal: '',
      form: EMPTY_TASK(),
      babyForm: { name: '', avatar: '', birthDate: '' },
      token: '',
      joinName: '',
      joinRelation: '',
      inviteForm: { name: '', relation: '' },
      inviteNotice: '',
      inviteLoading: false,
      birthdayForm: {},
      birthdayMonths: [],
      birthdayDays: [],
      birthdayMessages: [],
      wallPosts: [],
      calendarOpen: false,
      calendar: null,
      commentDraft: null,
      wallCursor: '',
      wallLoading: false,
      wallNotice: '',
      wallBabyId: 'all',
      wallBabyOptions: [],
      wallBabyIndex: 0,
      wallComposerBabies: [],
      wallComposerIndex: 0,
      wallComposerOpen: false,
      wallTargetsReady: false,
      wallDraft: { babyId: '', text: '', photos: [] },
      wallUploading: false,
      profileName: '',
      profileMemberId: '',
      profileEditorOpen: false,
      inviteToken: '',
      frequencies: [
        { id: 'once', label: '仅一次' },
        { id: 'daily', label: '每天' },
        { id: 'interval', label: '每隔几天' },
        { id: 'weekly', label: '每周几' },
      ],
      week: [1, 2, 3, 4, 5, 6, 7].map((n, i) => ({
        n,
        label: '一二三四五六日'[i],
        selected: [1, 3, 5].includes(n),
      })),
      tabs: [
        { id: 'today', icon: '☀', label: '今天' },
        { id: 'history', icon: '◷', label: '历史' },
        { id: 'tasks', icon: '☷', label: '任务' },
        // @media-begin
        { id: 'photos', icon: '▧', label: '照片墙' },
        // @media-end
        { id: 'family', icon: '♡', label: '家人' },
      ],
    },

    /**
     * 首次启动直接体验家庭清单，当前进程已有会话才恢复连接。
     * @param {object} query 微信页面参数，可含邀请令牌或事项定位信息，不含可信身份。
     * @returns {Promise<void>} 初始化完成后记录当前页面访问，失败由页面展示。
     */
    async onLoad(query) {
      // 邀请链接只携带随机token，受邀人接受后由服务端原子校验并加入。
      this.setData({ token: (query && query.invite) || '' });
      // @media-begin
      this.receiveSharedTask(query);
      this.receiveSharedPhoto(query);
      // @media-end
      // 邀请与分享参数只暂存。即使带卡片首次进入，也要先由本人选择连接。
      if (api.hasFamilySession() || api.isReviewMode()) await this.boot();
      else await this.startDemo();
      if (!this._unloaded)
        this.recordActivity({ kind: 'page_view', view: this.data.gate ? 'gate' : this.data.view });
    },
    /**
     * 恢复前台同步和页面访问记录。
     * @returns {void} 每个页面实例只保留一个前台轮询计时器。
     */
    onShow() {
      // 首次初始化由onLoad记录；再次进入前台才补充本次可见页面访问。
      if (this.data.ready)
        this.recordActivity({ kind: 'page_view', view: this.data.gate ? 'gate' : this.data.view });
      if (this.data.ready && !this.data.gate) this.refresh();
      // @media-begin
      // 从原生图片预览或微信聊天返回时，恢复可见网格监听，不下载离屏历史。
      this._wallHidden = false;
      if (!this.data.gate && this.data.view === 'photos')
        void this.observeWallPosts(this.data.wallPosts, this._wallGeneration);
      // @media-end
      // 定期拉取可见页面，家人操作后会同步；不在后台持续运行。
      clearInterval(this._poll);
      this._poll = setInterval(() => {
        // 编辑和提交时跳过静默同步，避免刷新覆盖用户正在确认的内容。
        if (!this.data.gate && !this.data.demo && !this.data.modal && !this.data.busy)
          this.refresh(true);
      }, 20000);
    },
    /**
     * 进入后台后停止轮询并尽力提交积累的无内容行为。
     * @returns {void} 不阻塞微信页面切换。
     */
    onHide() {
      // 后台页面不继续拉取家庭快照，降低网络和云调用消耗。
      clearInterval(this._poll);
      // @media-begin
      // 暂时进入聊天只暂停取图，已提交的点赞和评论仍需收到结果并解锁。
      this._wallHidden = true;
      this.pauseWallImages();
      // @media-end
      if (this._activity) void this._activity.flush();
    },
    /**
     * 销毁页面实例持有的轮询和行为缓冲。
     * @returns {void} 已卸载页面不再保留待发送事件。
     */
    onUnload() {
      // 页面已销毁时，进行中的首次连接不再重试或更新旧实例。
      this._unloaded = true;
      // 实例销毁时清理两类计时器，防止旧页面重复同步和重复上报。
      clearInterval(this._poll);
      this.cancelWallCovers?.();
      if (this._activity) this._activity.stop();
    },
    /**
     * 手动重试家庭初始化或当前日期同步，并恢复待处理分享定位。
     * @returns {Promise<void>} 请求结束后关闭下拉动画，失败保留重试目标。
     */
    async onPullDownRefresh() {
      try {
        // @media-begin
        // 评论提交期间不并发刷新整墙，避免覆盖刚保存的评论。
        if (this.data.view === 'photos' && this.data.busy) return;
        // 照片墙手动刷新只更新动态元数据，仍不下载历史图片。
        if (!this.data.gate && this.data.view === 'photos' && !this._sharedPhoto) {
          await this.loadPhotoWall(true);
          return;
        }
        // @media-end
        await (this.data.gate ? this.boot() : this.refresh());
        // 网络恢复后继续未完成的卡片定位；请求失败时仍保留目标供下次重试。
        if (!this.data.gate) await this.openSharedTask?.();
        if (!this.data.gate) await this.openSharedPhoto?.();
      } finally {
        // 下拉动画独立于业务请求，失败或定位不到事项也必须结束。
        wx.stopPullDownRefresh();
      }
    },
    /**
     * 两个入口复用记录页，不把家庭身份或照片链接写进路径。
     * @param {object} event 宝宝卡片提供编号，照片墙不传编号。
     * @returns {void} 忙碌或本地体验时留在当前页。
     */
    openJournal(event) {
      if (this.data.demo || this.data.busy || this.data.gate) return;
      // 只有宝宝入口可以指定成长记录的归属。
      const id = event.currentTarget.dataset.id;
      wx.navigateTo({
        url: '/pages/journal/index' + (id ? '?babyId=' + encodeURIComponent(id) : ''),
      });
    },

    /**
     * 初始化家庭入口，合并首屏、重试按钮和下拉刷新同时发起的连接。
     * @returns {Promise<void>} 当前初始化完成后更新家庭页或展示错误。
     */
    boot() {
      // 下拉刷新也复用正在连接的请求，避免先结束下拉动画或发出重复初始化。
      if (!this._bootPromise)
        this._bootPromise = this.connectFamily().finally(() => {
          // 成功、失败都释放标记，后续点击可以重新连接。
          this._bootPromise = null;
        });
      return this._bootPromise;
    },

    /**
     * 从真实后端确认成员身份，再加载该身份可访问的资料。
     * @returns {Promise<void>} 连接失败时保留重试入口，成功后恢复原有成员、邀请与分享流程。
     */
    async connectFamily() {
      const { apiBaseUrl, envId, cloudRunEnvId, cloudRunService } = api.config;
      const cloudConfigured = !!(apiBaseUrl || envId || cloudRunEnvId || cloudRunService);
      // 连接过程中保留首屏等待状态，避免短暂中断被显示为未配置服务。
      this.setData({ ready: false, cloudConfigured, error: '', reviewMode: api.isReviewMode() });
      if (!cloudConfigured) {
        // 未配置共享服务时明确留在欢迎页，示例只能由用户主动进入。
        this.setData({ ready: true, gate: true, cloudAvailable: false });
        return;
      }
      try {
        // bootstrap只提供当前用户状态，邀请加入成功后成员权限立即生效。
        const status = await this.loadFamilyAccess();
        if (this._unloaded) return;
        this.setData({
          ready: true,
          gate: !status.member,
          cloudAvailable: true,
          bootstrap: status,
        });
        if (status.member) {
          // 先取得授权快照再处理卡片，分享路径本身不授予成员访问权限。
          await this.refresh();
          await this.openSharedTask?.();
          await this.openSharedPhoto?.();
        } else if (this.data.token && !status.canCreate) {
          // 邀请链接只传令牌，登录后才读取该邀请的展示资料。
          await this.loadInvitePreview();
        }
      } catch (error) {
        if (this._unloaded) return;
        // 初始化失败仍完成首屏加载，让用户能够看到错误并手动重试。
        if (this.handleReviewSessionError(error)) return;
        this.setData({ ready: true, error: error.message });
      }
    },

    /**
     * 获取当前成员状态，遇到传输失败时等待片刻后重试一次。
     * @returns {Promise<object|undefined>} 服务端成员状态，页面销毁时停止等待和重试。
     * @throws {Error} 业务拒绝或第二次连接失败时交由欢迎页处理。
     */
    async loadFamilyAccess() {
      const started = Date.now();
      try {
        return await api.call('bootstrap');
      } catch (error) {
        // 只为只读的成员状态检查重试，权限拒绝、配置错误均立即交回页面。
        if (error.code !== CONNECTION_ERROR) throw error;
        if (this._unloaded) return;
        // 冷容器或网络短暂不可达时给服务一个恢复窗口，日志只留阶段及耗时。
        console.warn('家庭服务首次连接失败，准备重试', { elapsedMs: Date.now() - started });
        await new Promise((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
        if (this._unloaded) return;
        // 如果上一轮登录请求失败，客户端自动获取新的一次性凭证。
        return api.call('bootstrap');
      }
    },

    /**
     * 在同一家庭应用中使用可操作的示例，不代替用户的云端家庭。
     * @returns {Promise<void>} 加载示例家庭，不发送真实家庭通知。
     */
    async startDemo() {
      // 切换先作废旧快照和身份。保留待处理邀请，连接后才能查预填资料。
      if (this.data.busy || this.data.refreshing || api.isReviewMode()) return;
      this._navigationVersion = (this._navigationVersion || 0) + 1;
      this._snapshot = null;
      api.setDemo(true);
      this.setData({
        ready: true,
        demo: true,
        view: 'today',
        scope: 'baby',
        filter: 'all',
        cloudAvailable: false,
        joinName: '',
        joinRelation: '',
        inviteNotice: '',
        bootstrap: {},
        calendarOpen: false,
        calendar: null,
        commentDraft: null,
        gate: false,
        date: d.chinaDate(new Date()),
        selectedBaby: 'all',
        error: '',
      });
      // 重新进入示例后再次使用邀请需重新核实，不能沿用失效预填。
      this._invitePreview = null;
      await this.refresh();
    },
    /**
     * 退出本地体验并重新确认真实家庭身份。
     * @returns {Promise<void>} 示例资料先清空，真实初始化成功后再展示家庭。
     */
    async leaveDemo() {
      if (!this.data.demo || this.data.busy || this.data.modal || this._unloaded) return;
      if (this._refreshPromise) await this._refreshPromise;
      if (!this.data.demo || this.data.busy || this._unloaded) return;
      this._navigationVersion = (this._navigationVersion || 0) + 1;
      // 数据源切回真实服务后立即丢弃示例快照，失败时不能继续显示为真实数据。
      api.setDemo(false);
      this._snapshot = null;
      this.setData({
        demo: false,
        gate: true,
        view: 'today',
        scope: 'baby',
        filter: 'all',
        selectedBaby: 'all',
        owner: false,
        calendarOpen: false,
        calendar: null,
        commentDraft: null,
        profileEditorOpen: false,
        profileMemberId: '',
        profileName: '',
        birthdayMessages: [],
        total: 0,
        doneCount: 0,
        progress: 0,
        wallBabyOptions: [],
        wallComposerBabies: [],
        // 任务、成员和执行流水一起撤下，防止切换数据源时短暂混显。
        rows: [],
        babies: [],
        members: [],
        taskList: [],
        events: [],
        messages: [],
        // 切换真实数据源时撤下墙帖和未发布照片，不能混入上一份体验上下文。
        wallPosts: [],
        wallCursor: '',
        wallDraft: { babyId: '', text: '', photos: [] },
        wallComposerOpen: false,
        wallPublishedId: '',
        wallPublishedCover: '',
        sharedPhotoId: '',
        // 关闭旧示例编辑器，避免尚未保存的示例表单被提交到真实家庭。
        modal: '',
      });
      // 欢迎页先恢复可见，再由服务端决定当前用户是否能够进入家庭。
      await this.boot();
      if (!this._unloaded && this.data.cloudAvailable)
        this.recordActivity({ kind: 'page_view', view: this.data.gate ? 'gate' : this.data.view });
    },

    /**
     * 同步当前可见日期，失败时不使用演示数据替代真实家庭。
     * @param {boolean} quiet 定时刷新时为true，保留错误提示但不反复弹窗。
     * @param {object} target 内部定位目标，可选view/date及事项筛选，仅在刷新成功后应用。
     * @returns {Promise<boolean>} 仅完成快照更新时为true；失败或正忙时为false。
     */
    refresh(quiet = false, target = {}) {
      // 正忙时不启动竞争请求，调用方也不能据此认为目标已经加载。
      if (this.data.refreshing || this.data.busy) return Promise.resolve(false);
      // 标签可等待并复用这一个在途请求，不能通过反复点击启动多个完整快照下载。
      const pending = this.loadSnapshot(quiet, target).finally(() => {
        if (this._refreshPromise === pending) this._refreshPromise = null;
      });
      this._refreshPromise = pending;
      return pending;
    },
    /**
     * 获取并提交同一导航上下文的家庭快照，迟到响应不能覆写新的标签。
     * @param {boolean} quiet 后台同步为true，不反复弹出网络错误。
     * @param {object} target 日期或分享定位目标，仅成功且导航仍有效时提交。
     * @returns {Promise<boolean>} 本次响应已应用时为true，失败或导航已变化时为false。
     */
    async loadSnapshot(quiet, target) {
      const generation = this._navigationVersion || 0;
      this.setData({ refreshing: true });
      try {
        const today = d.chinaDate(new Date());
        // 今天页跨午夜自动切换；历史页保留正在查看的日期。
        // 分享目标先只用于请求，避免网络失败时旧数据被贴上目标日期。
        const view = target.view || this.data.view;
        const date = view === 'history' ? target.date || this.data.date : today;
        const snapshot = await api.call('snapshot', { date });
        // 请求期间允许切标签，旧请求即使成功也不能恢复旧日期、视图或清单。
        if (generation !== (this._navigationVersion || 0)) return false;
        // 请求成功后同时提交日期、筛选与快照；失败保留此前可用页面。
        this._snapshot = snapshot;
        this._snapshotLoadedAt = Date.now();
        this.setData({
          ...target,
          gate: false,
          error: '',
          today,
          date,
          timelinePending: false,
          // 成员和头像均使用同一份已授权快照，不混用请求前的家庭资料。
          owner: snapshot.home.ownerId === snapshot.actorId,
          babies: snapshot.home.babies.map((b) => ({
            // 共享模式仅显示后端签发的图片地址，原始文件标识不能直接当作URL。
            ...b,
            picture: b.avatarUrl || (this.data.demo ? b.avatar : ''),
            // 没有可用头像时使用称呼首字，不为展示再请求额外个人资料。
            initial: b.name.slice(0, 1),
          })),
          members: snapshot.home.members
            .filter((m) => m.active)
            .map((m) => ({
              // 编辑入口只属于管理员或本人，家庭身份称呼不参与权限判断。
              // 保留服务端规范化的生日和家庭称呼，展示层不根据称呼推断角色。
              ...m,
              // 私有短链由统一客户端解析，原始文件标识只在本地体验中作兼容显示。
              picture: m.avatarUrl || (this.data.demo ? m.avatar || '' : ''),
              initial: m.name.slice(0, 1),
              isOwner: m.id === snapshot.home.ownerId,
              isSelf: m.id === snapshot.actorId,
              canEditAvatar:
                snapshot.home.ownerId === snapshot.actorId || m.id === snapshot.actorId,
              canEditBirthday:
                snapshot.home.ownerId === snapshot.actorId || m.id === snapshot.actorId,
            })),
          requests: snapshot.requests,
          profileName: snapshot.home.members.find((m) => m.id === snapshot.actorId).name,
          profileMemberId: snapshot.actorId,
          configured: snapshot.configured,
          // 本地授权状态只用于提示，实际微信可发送额度仍由后端发送结果决定。
          subscribed: snapshot.subscribed,
          createdDate: snapshot.home.createdDate,
        });
        // 派生清单使用新快照及新筛选，不能复用另一日期的完成状态。
        this.renderRows();
        if (this.data.calendarOpen) this.paintCalendar();
        // 家庭快照迟于照片墙打开时也同步选项，宝宝改名或新增无需反复退出进入。
        if (this.data.view === 'photos') this.syncWallTargets?.(snapshot.home.babies);
        // 明确成功信号，分享控制器此时才允许消费定位请求。
        return true;
      } catch (error) {
        // 保留错误供界面重试；普通连接失败不丢弃已有授权快照。
        if (this.handleReviewSessionError(error)) return false;
        // 普通旧请求失败不覆盖新页面；权限失效必须继续处理，不能以导航变化掩盖。
        if (generation !== (this._navigationVersion || 0) && !/无权/.test(error.message))
          return false;
        this.setData({ error: error.message });
        // 被移除后立即清空已显示的家庭资料，不退回本地体验绕过权限。
        if (/无权/.test(error.message)) {
          this._navigationVersion = (this._navigationVersion || 0) + 1;
          this.cancelWallCovers?.();
          this._snapshot = null;
          this._calendarSeq = (this._calendarSeq || 0) + 1;
          this._birthdays = [];
          this.setData({
            gate: true,
            calendar: null,
            calendarOpen: false,
            commentDraft: null,
            timelinePending: false,
            babies: [],
            members: [],
            rows: [],
            events: [],
            taskList: [],
            messages: [],
            // 失去成员权限后同样撤下墙帖与私有草稿，不仅清空当天事项。
            wallPosts: [],
            wallCursor: '',
            wallDraft: { babyId: '', text: '', photos: [] },
            wallComposerOpen: false,
            wallPublishedId: '',
            wallPublishedCover: '',
            sharedPhotoId: '',
          });
        }
        // 轮询仍保留错误状态，但不持续打断用户。
        if (!quiet) wx.showToast({ title: error.message, icon: 'none' });
        return false;
      } finally {
        // 成功、失败和提前返回都释放刷新标记，允许用户继续重试。
        this.setData({ refreshing: false });
      }
    },

    /**
     * 提交一次业务操作，统一处理忙碌、失败提示与提交后的刷新。
     * @param {string} action 服务端业务白名单操作名。
     * @param {object} data 表单组装的业务参数，不能作为可信身份或时间。
     * @param {string} successMessage 可选的成功轻提示，仅成功提交后显示。
     * @returns {Promise<object|null>} 成功结果，失败或已有请求执行时为空。
     */
    async run(action, data, successMessage = '') {
      // 同一页面只允许一个业务请求，避免重复点击创建两份任务或邀请。
      if (this.data.busy) return null;
      this.setData({ busy: true, error: '' });
      let result = null;
      try {
        result = await api.call(action, data);
        // 成功提示只在可信响应后展示，拍照或点击并不代表事项已经完成。
        wx.showToast({
          title: successMessage || result.message || '已保存',
          icon: 'none',
          duration: successMessage ? 3500 : 2500,
        });
      } catch (error) {
        // 失败保留输入和对话框上下文，由调用者按非空返回值决定是否关闭。
        if (this.handleReviewSessionError(error)) return null;
        wx.showModal({ title: '暂时没有完成', content: error.message, showCancel: false });
      } finally {
        // 请求失败也释放忙碌状态，用户才能修正输入或重新提交。
        this.setData({ busy: false });
      }
      // 已提交结果与后续刷新分别处理；刷新失败不能把成功事务重新提交。
      if (result && !this.data.gate) await this.refresh();
      return result;
    },

    /**
     * 生成用户主动选择收件人的邀请、具体事项或照片动态卡片。
     * @param {object} e 微信分享事件，dataset.kind区分照片，id指向已授权读取的内容。
     * @returns {object} 微信卡片标题与页面路径，不携带成员身份或越权参数。
     */
    onShareAppMessage(e) {
      // @media-begin
      const dataset = (e && e.target && e.target.dataset) || {};
      // 只有动态按钮能启用照片封面，右上角菜单仍分享小程序入口。
      if (dataset.kind === 'photo') return this.buildWallShareCard(dataset.id);
      // @media-end
      // 平台发送的分享卡片由用户手动选择收件人；不会自动私信或拉人入家。
      if (this.data.modal === 'invite' && this.data.inviteToken && !this.data.demo)
        return {
          title: '邀请你一起照顾宝宝 ♡',
          imageUrl: '/assets/family-icon.png',
          path: `/pages/index/index?invite=${this.data.inviteToken}`,
        };
      // @media-begin
      const id = e && e.target && e.target.dataset.id;
      // 事项必须来自当前显示清单，演示数据不能生成伪装成真实任务的链接。
      const row = this.data.rows.find((r) => r.id === id);
      if (row && !this.data.demo) return shareTaskCard(row, this.data.date);
      // @media-end
      // 右上角菜单等没有具体事项的分享只打开首页，不臆造任务定位信息。
      return {
        title: '双宝家暖心小事记 · 一起照顾宝宝',
        imageUrl: '/assets/family-icon.png',
        path: '/pages/index/index',
      };
    },
    /**
     * 将无内容页面行为送入小批量队列，不记录宝宝资料或点击携带的表单参数。
     * @param {object} event 白名单kind/name/view，不允许在此附带输入内容。
     * @returns {void} 日志是尽力记录，不阻断主业务。
     */
    recordActivity(event) {
      // 首次有事件才创建队列；复用同一实例以合并连续点击的网络请求。
      if (!this._activity)
        this._activity = createActivityLogger(
          (data) => api.call('recordActivity', data),
          () => !api.isDemo() && !!this.data.cloudAvailable
        );
      // 只由白名单交互传入页面与方法名，表单内容不进入此上传入口。
      this._activity.record(event);
    },
  })
);
