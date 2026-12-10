use super::*;

#[test]
fn parse_max_connections_uses_default_when_unset_or_invalid() {
    assert_eq!(parse_max_connections(None), DEFAULT_MAX_CONNECTIONS);
    assert_eq!(parse_max_connections(Some("")), DEFAULT_MAX_CONNECTIONS);
    assert_eq!(parse_max_connections(Some("   ")), DEFAULT_MAX_CONNECTIONS);
    assert_eq!(parse_max_connections(Some("abc")), DEFAULT_MAX_CONNECTIONS);
    assert_eq!(parse_max_connections(Some("-5")), DEFAULT_MAX_CONNECTIONS);
}

#[test]
fn parse_max_connections_clamps_to_valid_range() {
    assert_eq!(parse_max_connections(Some("0")), MIN_MAX_CONNECTIONS);
    assert_eq!(parse_max_connections(Some("1")), 1);
    assert_eq!(parse_max_connections(Some(" 48 ")), 48);
    assert_eq!(parse_max_connections(Some("200")), 200);
    assert_eq!(parse_max_connections(Some("999")), MAX_MAX_CONNECTIONS);
}
