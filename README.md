# BestCF-Local

在线 CF 域名优选，支持官方边缘域名、第三方优选域名、反代域名（PROXYIP 域名）。

纯本地运行，测速请求由本机直接发起，不受浏览器 CORS 限制，反代域名即使无有效证书也能测出真实延迟与落地机房。测速结果受当前系统代理或 VPN 环境影响，可反映真实链路质量。

## 🚀 支持平台

- [x] Windows x64 (x86_64)
- [x] Linux x64 (x86_64)
- [x] MacOS arm64 (Apple Silicon)
- [x] MacOS x64 (Intel)

### 🚧 暂不支持 / 计划中

- [ ] Windows x86 (32位)
- [ ] Windows arm64
- [ ] Linux arm64 (aarch64) / armv7
- [ ] Linux x86 (32位) / musl (Alpine)
- [ ] iOS (iPhone / iPad)
- [ ] Android / HarmonyOS (手机 / 平板)
- [ ] FreeBSD / OpenBSD
- [ ] 路由器系统 (OpenWrt / Padavan 等)

> *注：移动端（iOS/Android/纯血鸿蒙 NEXT）因为系统安全沙盒机制限制，不允许应用在后台随意监听本地 HTTP 端口供浏览器调用。鸿蒙系统虽然兼容 Android APK，但受限于此架构，本项目暂无法提供移动端版本。如需移动端，需彻底重写为原生 App。*

## 🛠️ 使用方法

1. 前往 Releases 页面下载对应平台的压缩包。
2. 解压到任意目录（请确保可执行文件与 `web` 文件夹在同一层级）。
3. 双击运行可执行文件（Windows 下为 `bestcf-local.exe`）。
4. 程序会自动启动本地服务并打开浏览器访问 `http://127.0.0.1:25880`。
5. 粘贴或导入你的域名列表，点击“开始测速”即可。

> **⚠️ 注意**：由于程序包含本地监听、忽略证书及多线程高并发网络请求，部分杀毒软件（如 360、Windows Defender）可能会误报拦截，请将程序加入信任白名单后运行。

## 💻 技术栈

使用 Rust 编写，前端使用原生 HTML/CSS/JS。
