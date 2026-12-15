fn main() {
    println!("cargo:rerun-if-changed=native/macos_capture.m");

    #[cfg(target_os = "macos")]
    {
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
            cc::Build::new()
                .file("native/macos_capture.m")
                .flag("-fobjc-arc")
                .flag("-mmacosx-version-min=14.0")
                .compile("osd_macos_capture");

            for fw in [
                "ScreenCaptureKit",
                "CoreMedia",
                "CoreVideo",
                "CoreGraphics",
                "CoreFoundation",
                "Foundation",
            ] {
                println!("cargo:rustc-link-lib=framework={fw}");
            }
        }
    }
}
