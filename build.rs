fn main() {
    // 仅在目标平台为 Windows 时执行
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        let mut res = winres::WindowsResource::new();
        
        // 兼容 GitHub Actions (Ubuntu 交叉编译到 Windows)
        // 显式指定带前缀的 MinGW 工具链名称，防止 winres 找不到工具
        if std::env::consts::OS == "linux" {
            res.set_windres_path("x86_64-w64-mingw32-windres");
            res.set_ar_path("x86_64-w64-mingw32-ar");
        }

        // 你的个人信息
        res.set("CompanyName", "CB_X2_Jun");
        res.set("FileDescription", "CF 域名在线优选本地版");
        res.set("ProductName", "BestCF Local");
        res.set("ProductVersion", "0.1.1");
        res.set("FileVersion", "0.1.1");
        res.set("LegalCopyright", "© 2026 CB_X2_Jun. All rights reserved.");
        res.set("OriginalFilename", "bestcf-local.exe");

        // 如果你想连图标一起换掉，把 icon.ico 放在根目录，取消下面这行的注释
        // res.set_icon("icon.ico");

        res.compile().unwrap();
    }
}
