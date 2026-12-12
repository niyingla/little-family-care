const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'miniprogram');
const output = path.join(root, 'dist', 'family');

// 只打包家庭协作所需模块，无审核身份判断或远程开关。相册等历史模块留在源码库。
const files = [
  'app.js',
  'app.json',
  'app.wxss',
  'sitemap.json',
  'assets/family-icon.png',
  ...[
    'activity-client',
    'activity-policy',
    'avatar-cache',
    'client',
    'domain',
    'forms',
    'media-policy',
    'task-feedback',
    'transport',
  ].map((name) => 'utils/' + name + '.js'),
  ...[
    'index/index.js',
    'index/index.json',
    'index/index.wxml',
    'review/index.js',
    'review/index.wxml',
    'review/index.wxss',
    'review/index.json',
    'journal/index.js',
    'journal/index.wxml',
    'journal/index.wxss',
  ].map((name) => 'pages/' + name),
  ...[
    'birthdays',
    'calendar',
    'family',
    'following',
    'invitations',
    'review',
    'tasks',
    'timeline',
  ].map((name) => 'pages/index/controllers/' + name + '.js'),
  ...['birthdays', 'calendar', 'family', 'forms', 'tasks', 'today'].map(
    (name) => 'pages/index/templates/' + name + '.wxml'
  ),
];

/**
 * 只在构建时移除独立内容模块。缺失、嵌套或不成对的标记直接阻止输出。
 * @param {string} name 白名单内相对路径。
 * @param {string} sourceText JS 或 WXML 源码。
 * @returns {string} 所有身份一致的协作代码，禁止动态载入未打包模块。
 */
function collaborationOnly(name, sourceText) {
  const lines = [];
  let media = false;
  for (const line of sourceText.split(/\r?\n/)) {
    const marker = line.trim().match(/^(?:\/\/ |<!-- )@media-(begin|end)(?: -->)?$/);
    if (marker) {
      const opening = marker[1] === 'begin';
      if (opening === media) throw Error(name + ' 的内容区块标记不匹配');
      media = opening;
    } else if (!media) lines.push(line);
  }
  if (media) throw Error(name + ' 的内容区块没有闭合');
  const text = lines.join('\n');
  // 若后续重构忘记标记，必须在发布包生成前失败。
  const active = lines.filter((line) => !/^\s*(?:\/\/|\*)/.test(line)).join('\n');
  if (
    /@media-|listPhotoPosts|publishPhotoPost|uploadWallPhoto|addPhotoComment|setPhotoPostLike|uploadCompletionPhoto|shareTaskCard|previewMemory|bindtap="previewCompletionPhoto"|照片墙|那年今日|拍照记录并完成/.test(
      active
    )
  )
    throw Error(name + ' 仍含图文功能，请复核打包内容');
  return text;
}

/**
 * 生成项目并检查上一次构建是否遗留不属于当前清单的文件。
 * @param {string} directory 独立输出目录，不能指向原生源码根。
 * @param {object} config 当前客户端公开配置，测试直接传入模拟环境。
 * @returns {string} 可供微信工具导入的项目目录。
 */
function buildFamily(directory = output, config = require('../miniprogram/config')) {
  const target = path.join(directory, 'miniprogram');
  if (path.resolve(target) === source) throw Error('输出路径不能覆盖源码');
  const project = require('../project.config.json');
  const result = new Map();
  // 仅导出小程序客户端公开配置。测试库、业务密钥和开发者本地调试配置均不复制。
  const clientConfig = {};
  for (const key of ['cloudRunEnvId', 'cloudRunService', 'envId', 'apiBaseUrl', 'templateId']) {
    clientConfig[key] = config[key] || '';
  }
  result.set('config.js', 'module.exports = ' + JSON.stringify(clientConfig, null, 2) + ';\n');
  for (const name of files) {
    const bytes = fs.readFileSync(path.join(source, name));
    result.set(
      name,
      /\.(js|wxml)$/.test(name) ? collaborationOnly(name, bytes.toString('utf8')) : bytes
    );
  }
  // 不清空目录或静默覆盖额外文件，防止错误目录、旧页面或用户资料意外进入包内。
  if (fs.existsSync(target)) {
    for (const entry of fs.readdirSync(target, { recursive: true, withFileTypes: true })) {
      const key = path
        .relative(target, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join('/');
      if (entry.isSymbolicLink() || (!entry.isDirectory() && !result.has(key)))
        throw Error('构建目录有额外文件，请改用干净目录');
    }
  }
  for (const [name, data] of result) {
    const file = path.join(target, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  // 正式与测试共用同一个入口，不根据账号或微信运行环境切换能力。
  const settings = {
    appid: project.appid,
    libVersion: project.libVersion,
    projectname: 'little-family-care',
    miniprogramRoot: 'miniprogram/',
    compileType: 'miniprogram',
    setting: { es6: true, minified: true, urlCheck: true },
  };
  fs.writeFileSync(
    path.join(directory, 'project.config.json'),
    JSON.stringify(settings, null, 2) + '\n'
  );
  return directory;
}
if (require.main === module) {
  require('./prepare.cjs');
  console.log('家庭协作包已生成', buildFamily());
}
module.exports = { buildFamily };
