fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        let mut res = winres::WindowsResource::new();
        
        // 兼容 Ubuntu 交叉编译
        if std::env::consts::OS == "linux" {
            res.set_windres_path("x86_64-w64-mingw32-windres");
            res.set_ar_path("x86_64-w64-mingw32-ar");
            res.set_gcc_path("x86_64-w64-mingw32-gcc");
        }

        // 从环境变量读取版本号（在 CI 中传入），如果没有则用默认
        let version = std::env::var("RELEASE_VERSION").unwrap_or_else(|_| "0.1.1".to_string());
        let version_clean = version.trim_start_matches('v'); // 去掉 v 前缀

        res.set("CompanyName", "CB_X2_Jun");
        res.set("FileDescription", "CF 域名在线优选本地版");
        res.set("ProductName", "BestCF Local");
        res.set("ProductVersion", &version_clean);
        res.set("FileVersion", &version_clean);
        res.set("LegalCopyright", "© 2026 CB_X2_Jun. All rights reserved.");
        res.set("OriginalFilename", "bestcf-local.exe");

        res.compile().unwrap();
    }
}
