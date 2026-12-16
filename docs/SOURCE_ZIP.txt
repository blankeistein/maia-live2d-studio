语核酱 Live2D Studio 单角色源码包

语核酱素材禁止商用，分享时须保留署名、版权声明和许可信息。
Copyright (c) 2026 Misakago / LangCore Live2D Studio Contributors.
语核酱角色作者：Misakago
项目来源：https://github.com/Misakago/langcore-live2d-studio

素材与代码的使用范围

语核酱的立绘、头像、拆分图层及绑定数据采用 CC BY-NC-ND 4.0。
可供个人学习、非商业研究和本地测试。未经权利人另行书面授权，
不得用于商业项目、收费服务或商品，也不得分发改编后的素材。
单独分享原始模型时，请一并保留 public/model/NOTICE.txt。
许可原文：https://creativecommons.org/licenses/by-nc-nd/4.0/
素材协议见 docs/ASSETS_LICENSE.md。

程序源码使用 GNU AGPL-3.0，完整条款见 LICENSE。
请保留源码中的版权及许可声明。第三方组件遵循各自许可。

运行方法

使用 Node.js 22.18+ 或 24 LTS，在包含 package.json 的目录中依次执行：
npm ci
npm run dev

打开终端显示的本地网址。执行 npm run build 生成 dist 目录，
执行 npm run preview 预览。面捕运行时从已安装的依赖中恢复，
面捕模型已随包提供，无需另行下载。

包内只附语核酱的头像、绑定数据和所需图层。未附其他角色、工坊封面、
二维码、宣传图、动画、视频和背景音乐。闪卡使用实时模型与渐变背景，
音乐可从本地导入。自行构建不会自动发布你的源码。

LangCore Live2D Studio — single-character source edition

LangCore artwork, avatar, layers and rig data are non-commercial only.
Credit Misakago and keep all copyright and license notices. Do not distribute
adapted assets without separate permission. See public/model/NOTICE.txt
and docs/ASSETS_LICENSE.md for CC BY-NC-ND 4.0 terms.
Studio source code is licensed separately under GNU AGPL-3.0. See LICENSE.
Use Node.js 22.18+ or 24 LTS. Run npm ci, then npm run dev.
