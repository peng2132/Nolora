fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        // Tauri's generated runtime configuration omits the WiX bundler settings.
        let config: serde_json::Value =
            serde_json::from_str(include_str!("tauri.conf.json")).expect("valid Tauri config");
        let code = config["bundle"]["windows"]["wix"]["upgradeCode"]
            .as_str()
            .expect("WiX upgradeCode for installed MSI updates");
        println!(
            "cargo:rustc-env=NOLORA_MSI_UPGRADE_CODE={{{}}}",
            code.to_ascii_uppercase()
        );
    }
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
