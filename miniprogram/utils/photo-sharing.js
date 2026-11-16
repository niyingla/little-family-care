/**
 * 从微信入口读取照片动态定位，分享参数不授予家庭访问权限。
 * @param {object} query 微信页面参数，仅接受32位随机动态ID。
 * @returns {string|null} 合法动态ID；路径、其他参数及无效值均不作为定位。
 */
function readSharedPhoto(query) {
  // 分享只定位现有帖子，不接受图片地址、成员身份或邀请信息。
  return query && typeof query.post === 'string' && /^[a-f0-9]{32}$/.test(query.post)
    ? query.post
    : null;
}

/**
 * 生成照片墙分享的基础卡片，首图不可用时仍能安全地转发定位。
 * @param {string} id 当前已授权读取或刚成功发布的动态ID。
 * @returns {object} 通用标题、固定封面和动态定位路径，无家庭私人内容。
 */
function sharePhotoCard(id) {
  // 调用方还需核对当前列表；格式校验同时限制页面路径只能携带随机编号。
  const post = readSharedPhoto({ post: id });
  return {
    title: '家人分享了一份小美好 ♡',
    // 显式指定兜底封面，避免微信默认截屏带出与本次分享无关的照片。
    imageUrl: '/assets/photo-wall-share.png',
    // 无效定位退回首页，不把外部路径或用户输入拼入分享链接。
    path: '/pages/index/index' + (post ? '?post=' + post : ''),
  };
}

/**
 * 识别微信真机和模拟器产生的本地封面，防止把服务器签名短链放进卡片。
 * @param {string} path 图片缓存路径或服务端图片地址。
 * @returns {boolean} 微信本机路径可直接用作卡片背景。
 */
function isLocalPhotoCover(path) {
  // 模拟器的 tmp 和 usr 虚拟域名对应微信本地文件，其他域名必须先下载。
  return typeof path === 'string' && /^(wxfile:\/\/|http:\/\/(tmp|usr)\/)/.test(path);
}

module.exports = { readSharedPhoto, sharePhotoCard, isLocalPhotoCover };
