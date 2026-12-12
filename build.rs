fn main() {
    // 仅在 Windows 目标上编译资源
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        let mut res = winres::WindowsResource::new();
        
        // 这里填入你的名字！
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
