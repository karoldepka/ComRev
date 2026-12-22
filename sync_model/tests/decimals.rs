//! Numbers keep their digits on the way through the protocol's JSON (Cargo.toml: serde_json's `float_roundtrip`).
//! Without it serde_json's quick parser gives the neighbouring number for about 1 in 20 numbers of 16 or 17 digits.

/// The JSON of a number, read and written again.
fn read_and_written(number: &str) -> String {
    serde_json::from_str::<serde_json::Value>(number).expect(number).to_string()
}

#[test]
fn decimals_as_people_type_them_come_back_as_typed() {
    for number in ["0.1", "19.99", "0.57", "2.675", "-1234.5", "1234567890.12345", "123456789012345"] {
        assert_eq!(read_and_written(number), number);
    }
}

#[test]
fn numbers_of_17_digits_come_back_digit_for_digit() {
    for number in ["211127940224.49182", "96485575788963.83", "1063446783.0471407", "11489225.368459813"] {
        assert_eq!(read_and_written(number), number);
    }
    // And spread over the 16- and 17-digit numbers, each written as the browser writes it (its shortest form).
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    for _ in 0..20_000 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let digits = 1_000_000_000_000_000 + state % 90_000_000_000_000_000;
        let places = 1 + (state >> 50) % 12;
        let number: f64 = format!("{digits}e-{places}").parse().expect("a number");
        let read: serde_json::Value = serde_json::from_str(&number.to_string()).expect("JSON");
        assert_eq!(read.as_f64(), Some(number), "{number}");
    }
}
