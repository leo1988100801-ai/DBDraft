// 打包时代替 tedious 引用的 @azure/identity、@azure/keyvault-keys、@azure/core-auth：
// 只支持用户名和密码登录，Azure 登录和 Always Encrypted 的密钥库都不可用。
class Unsupported {
    constructor() {
        throw new Error('不支持 Azure 登录，请使用用户名和密码');
    }
}

module.exports = {
    ClientSecretCredential: Unsupported,
    DefaultAzureCredential: Unsupported,
    ManagedIdentityCredential: Unsupported,
    UsernamePasswordCredential: Unsupported,
    CryptographyClient: Unsupported,
    KeyClient: Unsupported,
    isTokenCredential: () => false,
};
