const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
// 使用内置中性封面，避免邀请卡片默认截取家庭资料或任务清单。
fs.copyFileSync(
  path.join(root, 'assets/app-icon.png'),
  path.join(root, 'miniprogram/assets/family-icon.png')
);
// 共用规则只在一处维护；部署包各自携带依赖，云函数不跨目录引用。
for (const target of ['server', 'cloudfunctions/family/lib', 'cloudfunctions/reminder/lib']) {
  const dir = path.join(root, target);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(root, 'miniprogram/utils/domain.js'), path.join(dir, 'domain.js'));
  fs.copyFileSync(
    path.join(root, 'miniprogram/utils/activity-policy.js'),
    path.join(dir, 'activity-policy.js')
  );
  // 上传和读取大小共用策略，避免前端允许10MB而云端仍按旧上限拒绝。
  fs.copyFileSync(
    path.join(root, 'miniprogram/utils/media-policy.js'),
    path.join(dir, 'media-policy.js')
  );
}
for (const name of ['family', 'reminder']) {
  for (const file of [
    'service.cjs',
    'cloud.cjs',
    'activity.cjs',
    'birthdays.cjs',
    'photo-wall.cjs',
    'journal.cjs',
  ]) {
    const source = path.join(root, 'server', file);
    if (fs.existsSync(source))
      fs.copyFileSync(source, path.join(root, 'cloudfunctions', name, 'lib', file));
  }
}
console.log('已同步日历规则和云函数部署依赖');
