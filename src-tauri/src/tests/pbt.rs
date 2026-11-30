use proptest::{prelude::*, test_runner::RngSeed};
use std::{fs, path::Path, sync::Arc};
use uuid::Uuid;

use crate::{files, library::Vault};

pub(crate) fn config(cases: u32) -> ProptestConfig {
    let mut config = ProptestConfig::default();
    if std::env::var_os("PROPTEST_CASES").is_none() {
        config.cases = cases;
    }
    if matches!(config.rng_seed, RngSeed::Random) {
        config.rng_seed = RngSeed::Fixed(20261130);
    }
    // Capture new counterexamples as explicit fixtures. A test run need not write into the checkout.
    config.failure_persistence = None;
    config
}

pub(crate) fn vault_at(run: &Path) -> Arc<Vault> {
    let path = fs::canonicalize(run).unwrap().join("vault");
    fs::create_dir(&path).unwrap();
    let root = files::root_handle(&path).unwrap();
    let identity = files::directory_identity(&root, &path).unwrap();
    Vault::new(
        path,
        root,
        identity,
        Uuid::new_v4(),
        &run.join("data"),
        &run.join("cache"),
    )
    .unwrap()
    .0
}

pub(crate) fn text() -> impl Strategy<Value = String> {
    prop::collection::vec(
        prop::sample::select(vec![
            "a",
            "中",
            "cafe\u{301}",
            "📝",
            "\t",
            "\n",
            "\\",
            "\"",
            " ",
        ]),
        0..60,
    )
    .prop_map(|parts| parts.concat())
}
