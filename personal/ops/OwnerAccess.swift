// The private key and the current sign-in record belong to this Mac.
// Only the public key and delivery acknowledgements may be emitted in sync mode.
import Foundation
import Security
import Darwin

#if TESTING
let service = "local.rakazo.owner.test." + String(getpid())
#else
let service = "local.rakazo.owner.current"
#endif
let vault = service + ".delivery"
let args = CommandLine.arguments
func fail(_ message: String, _ status: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(status)
}
func item(_ name: String) -> [String:Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: name]
}
func read(_ name: String) -> (String,Data)? {
    var q = item(name)
    q[kSecReturnData as String] = true
    q[kSecReturnAttributes as String] = true
    var output: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &output)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let record = output as? [String:Any],
          let account = record[kSecAttrAccount as String] as? String,
          let data = record[kSecValueData as String] as? Data else {fail("키체인을 열 수 없어요. (\(status))")}
    return (account,data)
}
func save(_ name: String, account: String, label:String, value:Data) {
    let fields: [String:Any] = [kSecAttrAccount as String:account,kSecAttrLabel as String:label,kSecValueData as String:value]
    var status = SecItemUpdate(item(name) as CFDictionary, fields as CFDictionary)
    if status == errSecItemNotFound {
        var record = item(name).merging(fields){ _,new in new }
        record[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        status = SecItemAdd(record as CFDictionary, nil)
    }
    guard status == errSecSuccess, let (stored,bytes) = read(name), stored==account, bytes==value else {fail("키체인 저장에 실패했어요. (\(status))")}
}
func privateKey(create: Bool = false) -> SecKey {
    let attrs: [String:Any] = [kSecAttrKeyType as String:kSecAttrKeyTypeRSA,kSecAttrKeySizeInBits as String:4096]
    var error: Unmanaged<CFError>?
    if let (_,data)=read(vault) {
        var spec=attrs
        spec[kSecAttrKeyClass as String]=kSecAttrKeyClassPrivate
        guard let key=SecKeyCreateWithData(data as CFData,spec as CFDictionary,&error) else {fail("키체인 키를 불러오지 못했어요.")}
        return key
    }
    guard create, let key = SecKeyCreateRandomKey(attrs as CFDictionary,&error),
          let data=SecKeyCopyExternalRepresentation(key,&error) as Data? else {fail("키체인 연결이 필요해요.")}
    save(vault,account:"delivery",label:"개인 비서 · 이 Mac의 로그인 동기화 키",value:data)
    return key
}
func publish(){
    guard let pub=SecKeyCopyPublicKey(privateKey(create:true)),
          let key=SecKeyCopyExternalRepresentation(pub,nil) as Data? else {fail("공개 키를 만들지 못했어요.")}
    print(key.base64EncodedString())
    fflush(stdout)
}
func install(_ record: [String:String]) -> String {
    guard let email=record["email"],email.contains("@"),email.utf8.count<=254,
          let version=record["version"],UUID(uuidString:version) != nil,
          let blob=record["sealed"],let encrypted=Data(base64Encoded:blob),
          let plaintext=SecKeyCreateDecryptedData(privateKey(),.rsaEncryptionOAEPSHA256,encrypted as CFData,nil) as Data?,
          let password=String(data:plaintext,encoding:.utf8), (8...128).contains(password.utf16.count) else { fail("이 Mac에서 새 로그인 정보를 확인할 수 없어요.") }
    save(service,account:email,label:"개인 비서 · 로그인",value:plaintext)
    return version
}
#if TESTING
publish()
while let line=readLine(){
    if line=="end" {break}
    guard let data=line.data(using:.utf8),let payload=try? JSONDecoder().decode([String:String].self,from:data) else {fail("invalid fixture")}
    let version=install(payload)
    guard let (address,value)=read(service),address==payload["email"],String(data:value,encoding:.utf8)==payload["expected"] else {fail("sync mismatch")}
    print(version)
    fflush(stdout)
}
for key in [service,vault] {SecItemDelete(item(key) as CFDictionary)}
#else
let mode=args.count==2 ? args[1] : "login"
if mode=="--public" {publish();exit(0)}
guard ["--watch","--sync","login"].contains(mode) else {fail("잘못된 요청이에요.")}
let login=mode=="login"
if login && isatty(STDOUT_FILENO) != 0 {fail("비서 열기에서 실행하세요.")}
let child=Process(),input=Pipe(),output=Pipe()
child.executableURL=URL(fileURLWithPath:"/usr/bin/ssh")
let option=login ? "--current" : mode
child.arguments=["-oBatchMode=yes","-oForwardAgent=no","-oStrictHostKeyChecking=yes","-oConnectTimeout=8","-oServerAliveInterval=20","-oServerAliveCountMax=3","my-agent-host","cd ~/.local/share/rakazo-core && python3 -B owner-login.py "+option]
child.standardInput=input
if !login {child.standardOutput=output}
if login {
    guard let (email,secret)=read(service) else {exit(20)}
    guard let password=String(data:secret,encoding:.utf8) else {fail("키체인을 확인해 주세요.")}
    let data=try JSONSerialization.data(withJSONObject:["email":email,"password":password])
    try child.run()
    input.fileHandleForWriting.write(data)
} else {
    try child.run()
    var buffer=Data()
    let stream=output.fileHandleForReading
    while true {
        let bytes=stream.availableData
        if bytes.isEmpty {break}
        buffer.append(bytes)
        guard buffer.count<8192 else {fail("동기화 응답 오류")}
        while let end=buffer.firstIndex(of:10) {
            let line=buffer.prefix(upTo:end)
            guard let payload=try? JSONDecoder().decode([String:String].self,from:line) else {fail("동기화 응답을 읽지 못했어요.")}
            buffer.removeSubrange(...end)
            let ack=install(payload)
            input.fileHandleForWriting.write(Data((ack+"\n").utf8))
        }
    }
}
input.fileHandleForWriting.closeFile()
child.waitUntilExit()
exit(child.terminationStatus)
#endif
