fn main() {
    // Metal's Obj-C availability checks use compiler-rt. Rust supplies its own
    // arithmetic builtins but does not automatically link this Apple shim.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let output = std::process::Command::new("xcrun")
            .args(["clang", "-print-file-name=libclang_rt.osx.a"])
            .output()
            .expect("Locate Apple compiler runtime");
        let path = String::from_utf8(output.stdout).expect("Apple runtime path");
        let path = path.trim();
        assert!(
            output.status.success() && std::path::Path::new(path).is_file(),
            "Apple compiler runtime is unavailable"
        );
        println!("cargo:rustc-link-arg={path}");
    }
    tauri_build::build()
}
