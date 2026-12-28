import CryptoJS from 'crypto-js'

export function md5Base64(content): string {
    const hash = CryptoJS.MD5(content);
    return hash.toString(CryptoJS.enc.Base64);
}
