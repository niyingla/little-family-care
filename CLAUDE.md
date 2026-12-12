# 项目接入

这是原生微信家庭小程序，当前开发版本0.1.7。先读docs/需求说明.md和docs/代码接入.md，部署看docs/部署说明.md，关系表字段看docs/数据表说明.md。平台发布状态必须实时核对，package.json版本不能代替微信版本号。

- 0.1.7 上传前执行 npm run build:family，导入 dist/family，核对免登录示例和四栏导航。根工程保留图文扩展，不可直接作为家庭协作包上传。
- 当前主架构：微信云托管selfhost入口 + 阿里云MariaDB关系表 + 阿里云独立提醒timer。
- 纯业务规则单一来源miniprogram/utils/domain.js；改后npm run prepare同步副本，不手改生成文件。
- 当前33张业务表，无JSON业务列。模型/schema/描述在selfhost/relational；新增映射保持field_mask位序，数据库DDL与应用权限先于使用该表的后端上线。
- 照片墙入口server/photo-wall.cjs和miniprogram/pages/index/controllers/photo-wall.js；接口动作须加HTTP白名单并验证权限、幂等与迟到响应。
- 正式与review命名空间、会话、图片签名用途严格隔离，不使用真实家庭作为审核数据。
- 修改限于需求范围，保留无关代码、日志和配置；中文实质注释、清晰职责、关键参数与返回/异常说明，记录必要ID和结果，禁止敏感内容进入日志。
- 检查：npm ci、npm run prepare、npm test、npm run check、git diff --check；原生编译另设WECHAT_DEVTOOLS_PATH后npm run check:native。按本次改动检查格式，不顺带整理无关文件。
- 配置私钥、口令、OpenID、真实照片和数据库快照不得入Git或镜像；config.local.js与project.private.config.json仅本地。不要误提交DevTools引起的project.config.json本地改动。
- 提交日志包含实际release版本；提交、推送、迁移及发布按当前任务授权，不以指南代替操作授权。
