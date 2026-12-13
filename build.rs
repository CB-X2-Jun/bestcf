use std::env;
use std::fs::File;
use std::io::Write;
use std::path::Path;

fn main() {
    // 仅在 Windows 目标时执行
    if env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        let out_dir = env::var("OUT_DIR").unwrap();
        let rc_path = Path::new(&out_dir).join("resource.rc");
        
        let version = env::var("RELEASE_VERSION").unwrap_or_else(|_| "0.1.1".to_string());
        let version_clean = version.trim_start_matches('v');
        
        // 把 0.1.2 拆成 0,1,2,0 以满足 Windows 的 PE 格式要求
        let parts: Vec<&str> = version_clean.split('.').collect();
        let major = parts.get(0).unwrap_or(&"0");
        let minor = parts.get(1).unwrap_or(&"1");
        let patch = parts.get(2).unwrap_or(&"0");
        let build = parts.get(3).unwrap_or(&"0");

        // 手动编写 RC 资源文件内容
        let rc_content = format!(r#"
            1 VERSIONINFO
            FILEVERSION {major},{minor},{patch},{build}
            PRODUCTVERSION {major},{minor},{patch},{build}
            FILEFLAGSMASK 0x3fL
            FILEFLAGS 0x0L
            FILEOS 0x40004L
            FILETYPE 0x1L
            FILESUBTYPE 0x0L
            BEGIN
                BLOCK "StringFileInfo"
                BEGIN
                    BLOCK "040904b0"
                    BEGIN
                        VALUE "CompanyName", "CB_X2_Jun"
                        VALUE "FileDescription", "CF 域名在线优选本地版"
                        VALUE "FileVersion", "{version_clean}"
                        VALUE "LegalCopyright", "© 2026 CB_X2_Jun. All rights reserved."
                        VALUE "OriginalFilename", "bestcf-local.exe"
                        VALUE "ProductName", "BestCF Local"
                        VALUE "ProductVersion", "{version_clean}"
                    END
                END
                BLOCK "VarFileInfo"
                BEGIN
                    VALUE "Translation", 0x409, 1200
                END
            END
        "#);
        
        let mut file = File::create(&rc_path).unwrap();
        file.write_all(rc_content.as_bytes()).unwrap();
        
        // 编译并强制链接进去
        embed_resource::compile(&rc_path, embed_resource::NONE);
    }
}
