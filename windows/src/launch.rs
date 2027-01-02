pub fn selectors<'a>(distro: &'a str, user: &'a str) -> Result<Vec<&'a str>, &'static str> {
    let mut args = Vec::new();
    for (flag, value) in [("--distribution", distro), ("--user", user)] {
        if value.is_empty() {
            continue;
        }
        if value.starts_with('-') || value.chars().any(char::is_control) {
            return Err("Invalid WSL distribution or user.");
        }
        args.extend([flag, value]);
    }
    Ok(args)
}

pub fn is_chrome(path: &str) -> bool {
    path.rsplit(['\\', '/'])
        .next()
        .is_some_and(|file| file.eq_ignore_ascii_case("chrome.exe"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_distro_uses_its_default_user() {
        assert!(selectors("", "").unwrap().is_empty());
    }

    #[test]
    fn names_with_spaces_are_single_arguments_and_flags_are_rejected() {
        assert_eq!(
            selectors("Ubuntu Work", "wei").unwrap(),
            ["--distribution", "Ubuntu Work", "--user", "wei"]
        );
        assert!(selectors("--import", "wei").is_err());
        assert!(selectors("Ubuntu", "-e").is_err());
        assert!(selectors("Ubuntu", "bad\nuser").is_err());
    }

    #[test]
    fn chrome_filter_rejects_other_apps_even_when_titles_match() {
        assert!(is_chrome(
            r"C:\Program Files\Google\Chrome\Application\chrome.exe"
        ));
        assert!(!is_chrome(r"C:\bin\notchrome.exe"));
    }
}
