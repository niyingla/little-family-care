const api = require('../../../utils/client');

module.exports = {
  /**
   * 点击动态评论或现有评论开始回复。
   * @param {object} event data-id是动态编号，data-reply是可选评论编号。
   * @returns {void} 同一目标再次打开保留草稿。
   */
  openComment(event) {
    if (this.data.busy) return;
    const { id, reply } = event.currentTarget.dataset;
    const post = this.data.wallPosts.find((item) => item.id === id);
    if (!post) return;
    const target = post.comments?.find((c) => c.id === reply);
    // 切换动态不能携带另一张照片的回复内容。
    const text = this.data.commentDraft?.postId === id ? this.data.commentDraft.text : '';
    this.setData({
      commentDraft: { postId: id, replyTo: target?.id || '', name: target?.name || '', text },
    });
  },
  closeComment() {
    if (!this.data.busy) this.setData({ commentDraft: null });
  },
  /** @param {object} event 当前输入，不进入操作日志。 */
  inputComment(event) {
    if (!this.data.busy && this.data.commentDraft)
      this.setData({ 'commentDraft.text': event.detail.value });
  },
  /** @param {object} event 当前动态，展开超过三条的评论。 */
  expandComments(event) {
    return this.updateComments('listPhotoComments', { postId: event.currentTarget.dataset.id });
  },
  /** @returns {Promise<void>} 失败保留输入内容，不自动重发。 */
  async sendComment() {
    const draft = this.data.commentDraft;
    if (!draft || !draft.text.trim()) return;
    await this.updateComments('addPhotoComment', {
      postId: draft.postId,
      text: draft.text.trim(),
      replyTo: draft.replyTo,
    });
  },
  /** @param {object} event 当前动态及待删除评论的编号。 */
  async removeComment(event) {
    const { id, comment } = event.currentTarget.dataset;
    const generation = this._wallGeneration;
    const answer = await wx.showModal({
      title: '删除这条评论？',
      content: '删除后，家人将看不到这条评论。',
    });
    if (answer.confirm && generation === this._wallGeneration)
      await this.updateComments('deletePhotoComment', { postId: id, commentId: comment });
  },
  /**
   * 只刷新对应动态的评论区，不覆盖并发点赞结果和图片缓存。
   * @param {string} action 评论读写动作。
   * @param {object} data 当前目标和可选正文。
   * @returns {Promise<void>} 已离开的页面不接收迟到响应。
   */
  async updateComments(action, data) {
    if (this.data.busy || this.data.gate || this.data.view !== 'photos') return;
    // 翻页与刷新会整体替换墙帖列表，等新列表到达后再允许修改。
    if (this.data.wallLoading) {
      wx.showToast({ title: '照片墙正在刷新，请稍后再试', icon: 'none' });
      return;
    }
    const generation = this._wallGeneration;
    this.setData({ busy: true });
    try {
      const result = await api.call(action, data);
      if (this.data.gate || this.data.view !== 'photos' || generation !== this._wallGeneration)
        return;
      const index = this.data.wallPosts.findIndex((item) => item.id === data.postId);
      if (index < 0) return;
      const draft = this.data.commentDraft;
      // 删除当前回复目标后恢复普通评论，避免发送无效引用。
      const clear =
        action === 'addPhotoComment' || (data.commentId && draft?.replyTo === data.commentId);
      this.setData({
        ['wallPosts[' + index + '].comments']: result.comments,
        ['wallPosts[' + index + '].commentCount']: result.commentCount,
        ...(clear ? { commentDraft: null } : {}),
      });
    } catch (error) {
      if (!this.handleReviewSessionError(error) && generation === this._wallGeneration)
        wx.showToast({ title: error.message || '评论未更新，请重试', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
};
