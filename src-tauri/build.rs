fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/native_input.m");
        cc::Build::new()
            .file("src/native_input.m")
            .flags(["-fobjc-arc", "-fblocks"])
            .compile("nolora_native_input");
        for framework in ["AppKit", "Carbon", "WebKit"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build();
}
