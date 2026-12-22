import Foundation
import Security

// This executable never returns the password. Send it only to the private
// server's normal sign-in endpoint through the existing pinned SSH connection.
let service = "local.rakazo.owner"
let account = "owner@rakazo.test"

func stop(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrAccount as String: account,
    kSecAttrService as String: service
]
func credential() -> Data {
    var query = item
    query[kSecReturnData as String] = true
    var value: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &value)
    if status == errSecSuccess, let saved = value as? Data { return saved }
    guard status == errSecItemNotFound else { stop("Mac 키체인에 접근하지 못했어요. (\(status))") }
    guard CommandLine.arguments.contains("--setup") else {stop("저장한 로그인 정보가 없어요.")}
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess
      else {stop("비밀번호 생성에 실패했어요.")}
    let generated = Data(bytes).base64EncodedData()
    var record = item
    record[kSecValueData as String] = generated
    record[kSecAttrLabel as String] = "Rakazo · 개인 서버"
    let added = SecItemAdd(record as CFDictionary, nil)
    guard added == errSecSuccess else {stop("키체인 저장에 실패했어요. (\(added))")}
    return credential()
}
guard isatty(STDOUT_FILENO) == 0 else { stop("Rakazo 열기에서 실행하세요.") }
let password = credential()
let child = Process()
let pipe = Pipe()
child.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
let setup = CommandLine.arguments.contains("--setup") ? " --setup" : ""
child.arguments = ["-oBatchMode=yes","-oStrictHostKeyChecking=yes","-oConnectTimeout=10","my-agent-host",
    "cd ~/.local/share/rakazo-core && python3 owner-login.py" + setup]
child.standardInput = pipe
try child.run()
pipe.fileHandleForWriting.write(password)
pipe.fileHandleForWriting.closeFile()
child.waitUntilExit()
exit(child.terminationStatus)
