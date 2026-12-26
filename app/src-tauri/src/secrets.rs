//! Site passwords are kept encrypted by Windows, for this user account only.

#[cfg(windows)]
fn crypt(data: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let flags = CRYPTPROTECT_UI_FORBIDDEN;
    // No description, extra entropy or prompt.
    let done = unsafe {
        use std::ptr::{null, null_mut};
        if encrypt {
            CryptProtectData(&input, null(), null(), null(), null(), flags, &mut output)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), flags, &mut output)
        }
    };
    if done == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let result = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { LocalFree(output.pbData.cast()) };
    Ok(result)
}

#[cfg(not(windows))]
fn crypt(_data: &[u8], _encrypt: bool) -> Result<Vec<u8>, String> {
    Err("Saved passwords need Windows.".into())
}

#[tauri::command]
pub fn protect(text: String) -> Result<String, String> {
    Ok(crypt(text.as_bytes(), true)?.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[tauri::command]
pub fn unprotect(secret: String) -> Result<String, String> {
    let bytes = (0..secret.len())
        .step_by(2)
        .map(|i| secret.get(i..i + 2).and_then(|pair| u8::from_str_radix(pair, 16).ok()))
        .collect::<Option<Vec<u8>>>()
        .ok_or("Not a saved password.")?;
    String::from_utf8(crypt(&bytes, false)?).map_err(|err| err.to_string())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn comes_back_and_is_not_stored_plainly() {
        let secret = protect("p@ss word".into()).unwrap();
        assert!(!secret.contains("70407373"));
        assert_eq!(unprotect(secret).unwrap(), "p@ss word");
        assert!(unprotect("zz".into()).is_err());
    }
}
