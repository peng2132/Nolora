use super::*;
use crate::tests::pbt;
use proptest::prelude::*;

proptest! {
    #![proptest_config(pbt::config(24))]

    #[test]
    fn r11_fallback_swap_recovery_preserves_each_copy_at_every_interruption_point(
        old in pbt::text(),
        next in pbt::text(),
        stage in 0u8..3,
    ) {
        let (run, dir) = parent();
        let path = run.path();
        let note = "note.md";
        let work = ".nolora-x.write";
        let aside = ".nolora-x.write.swap";
        fs::write(path.join(aside), &old).unwrap();
        if stage != 1 { fs::write(path.join(work), &next).unwrap(); }
        if stage != 0 { fs::write(path.join(note), &next).unwrap(); }
        for _ in 0..2 {
            settle_fallback_swap(&dir, note, work).unwrap();
            prop_assert_eq!(fs::read(path.join(note)).unwrap(), if stage == 0 { old.as_bytes() } else { next.as_bytes() });
            prop_assert_eq!(fs::read(path.join(work)).unwrap(), if stage == 1 { old.as_bytes() } else { next.as_bytes() });
            if stage == 2 {
                prop_assert_eq!(fs::read(path.join(aside)).unwrap(), old.as_bytes());
            } else {
                prop_assert!(!path.join(aside).exists());
            }
        }
    }
}
