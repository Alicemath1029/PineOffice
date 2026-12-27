import AppKit
import Foundation

// Only the manual command and the opt-in updater run requests. They use
// ephemeral storage, never the local studio's cookies, and obey tight size caps.
private final class Download: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    let trust: UpdateTrust
    let bytes: Int64
    let location: URL
    let completion: (URL?) -> Void
    private var result: URL?

    init(_ trust:UpdateTrust, _ bytes:Int64, _ location:URL, _ completion:@escaping (URL?)->Void) {
        self.trust = trust
        self.bytes = bytes
        self.location = location
        self.completion = completion
    }
    func start(_ url:URL) {
        guard trust.allows(url) else { completion(nil); return }
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 600
        let session = URLSession(configuration:config,delegate:self,delegateQueue:nil)
        session.downloadTask(with:url).resume()
        session.finishTasksAndInvalidate()
    }
    func urlSession(_ session:URLSession, task:URLSessionTask,
                    willPerformHTTPRedirection response:HTTPURLResponse, newRequest request:URLRequest,
                    completionHandler:@escaping (URLRequest?)->Void) {
        completionHandler(request.url.map(trust.allows) == true ? request : nil)
    }
    func urlSession(_ session:URLSession, downloadTask:URLSessionDownloadTask, didWriteData bytesWritten:Int64,
                    totalBytesWritten:Int64, totalBytesExpectedToWrite:Int64) {
        if totalBytesWritten > bytes || totalBytesExpectedToWrite > bytes { downloadTask.cancel() }
    }
    func urlSession(_ session:URLSession, downloadTask:URLSessionDownloadTask, didFinishDownloadingTo file:URL) {
        guard let reply = downloadTask.response as? HTTPURLResponse, reply.statusCode == 200,
              let url = reply.url, trust.allows(url),
              let info = try? file.resourceValues(forKeys:[.fileSizeKey]), let size = info.fileSize, size <= bytes
        else { return }
        do {
            try FileManager.default.moveItem(at:file,to:location)
            result = location
        } catch { result = nil }
    }
    func urlSession(_ session:URLSession, task:URLSessionTask, didCompleteWithError error:Error?) {
        completion(error == nil ? result : nil)
    }
}

final class UpdateService {
    private var busy = false
    private var trust: UpdateTrust? {
        UpdateTrust(info:Bundle.main.infoDictionary ?? [:])
    }
    private func notice(_ title:String, _ detail:String = "") {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = detail
        alert.runModal()
    }
    private func finish(_ error:Error?) {
        DispatchQueue.main.async {
            self.busy = false
            if let error {
                if case UpdateError.current = error { self.notice("当前已是最新版本") }
                else { self.notice("无法验证更新","请检查网络、发行签名与版本。现有应用和工作室数据均已保留。") }
            }
        }
    }
    func check() {
        guard !busy else { notice("更新正在进行"); return }
        guard supported, let trust else {
            notice("当前安装包未启用在线更新","本地构建没有配置可信发行源。请通过原始安装渠道获取新版。")
            return
        }
        let storage = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at:storage,withIntermediateDirectories:false,
                                                    attributes:[.posixPermissions:0o700])
        } catch { notice("更新临时目录不可用"); return }
        busy = true
        Download(trust,16_384,storage.appendingPathComponent("release.json")) { file in
            defer { try? FileManager.default.removeItem(at:storage) }
            do {
                guard let file else { throw UpdateError.invalid }
                let release = try trust.verify(Data(contentsOf:file))
                DispatchQueue.main.async { self.offer(release,trust) }
            } catch { self.finish(error) }
        }.start(trust.manifest)
    }
    private func offer(_ release:Release, _ trust:UpdateTrust) {
        let panel = NSSavePanel()
        panel.title = "已验证松屿工作室 \(release.version) · \(release.bytes/1_048_576) MiB"
        panel.message = "下载通过签名和内容校验后，将打开磁盘映像。退出旧版再拖到应用程序中完成替换。"
        panel.prompt = "下载并打开"
        panel.nameFieldStringValue = "PineOffice-\(release.version)-\(release.arch).dmg"
        guard panel.runModal() == .OK, let requested = panel.url else { busy = false; return }
        guard requested.pathExtension == "dmg", !FileManager.default.fileExists(atPath:requested.path),
              let url = URL(string:release.url) else {
            busy = false
            notice("请为磁盘映像选择一个尚未使用的 .dmg 文件名。")
            return
        }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        Download(trust,release.bytes,tmp) { file in
            defer { try? FileManager.default.removeItem(at:tmp) }
            do {
                guard let file else { throw UpdateError.invalid }
                try trust.verifyFile(file,release:release)
                try FileManager.default.moveItem(at:file,to:requested)
                DispatchQueue.main.async {
                    self.busy = false
                    NSWorkspace.shared.open(requested)
                }
            } catch { self.finish(error) }
        }.start(url)
    }
}


extension UpdateService {
    var supported: Bool {
        trust != nil && ProcessInfo.processInfo.environment["PINE_OFFLINE"] != "1"
    }
    var automatic: Bool { supported && UserDefaults.standard.bool(forKey:UpdatePaths.setting) }
    private var rollbacks: URL {
        Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent(UpdatePaths.rollbackName)
    }
    func showRollbacks() {
        if FileManager.default.fileExists(atPath:rollbacks.path) {
            NSWorkspace.shared.open(rollbacks)
        } else { notice("还没有自动更新的旧版副本") }
    }
    func toggle() {
        guard supported else { notice("此构建未启用自动更新"); return }
        if automatic {
            UserDefaults.standard.set(false,forKey:UpdatePaths.setting)
            return
        }
        let prompt = NSAlert()
        prompt.messageText = "启用自动更新？"
        prompt.informativeText = "启动时将连接 GitHub 检查新版，自动下载并验证签名。退出后仅替换可写的应用程序目录中的同一开发者版本，原版本会另存为回滚副本。可随时在菜单关闭。"
        prompt.addButton(withTitle:"启用自动更新")
        prompt.addButton(withTitle:"取消")
        if prompt.runModal() == .alertFirstButtonReturn {
            UserDefaults.standard.set(true,forKey:UpdatePaths.setting)
            try? FileManager.default.removeItem(at:UpdatePaths.failed)
            startAutomatic()
        }
    }
    func startAutomatic() {
        guard !busy, automatic, let trust else { return }
        if FileManager.default.fileExists(atPath:UpdatePaths.failed.path) {
            UserDefaults.standard.set(false,forKey:UpdatePaths.setting)
            notice("自动更新未能完成","已保留原版本并关闭自动安装。请从菜单选择检查更新，手动安装至可写的应用程序目录。")
            return
        }
        do { try UpdatePaths.prepare() } catch { return }
        if let release = try? UpdatePaths.pending(trust),
           FileManager.default.fileExists(atPath:UpdatePaths.archive(release).path) { return }
        busy = true
        let tmp = UpdatePaths.directory.appendingPathComponent(UUID().uuidString)
        Download(trust,16384,tmp) { file in
            defer { try? FileManager.default.removeItem(at:tmp) }
            do {
                guard let file else { throw UpdateError.invalid }
                let data = try Data(contentsOf:file)
                let release = try trust.verify(data)
                DispatchQueue.main.async { self.fetchAutomatic(trust,release,data) }
            } catch { DispatchQueue.main.async { self.busy = false } }
        }.start(trust.manifest)
    }
    private func fetchAutomatic(_ trust:UpdateTrust,_ release:Release,_ metadata:Data) {
        guard automatic, let url = URL(string:release.url) else { busy = false; return }
        let tmp = UpdatePaths.directory.appendingPathComponent(UUID().uuidString)
        Download(trust,release.bytes,tmp) { file in
            defer {
                try? FileManager.default.removeItem(at:tmp)
                DispatchQueue.main.async { self.busy = false }
            }
            do {
                guard let file else { throw UpdateError.invalid }
                try trust.verifyFile(file,release:release)
                let dest = UpdatePaths.archive(release)
                guard rename(file.path,dest.path) == 0 else { throw UpdateError.invalid }
                try metadata.write(to:UpdatePaths.active,options:.atomic)
            } catch { return }
        }.start(url)
    }
    func installAtQuit() {
        guard automatic, let trust, (try? UpdatePaths.pending(trust)) != nil else { return }
        let helper = Process()
        helper.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/PineOfficeInstaller")
        helper.arguments = [String(getpid())]
        helper.environment = ["HOME":UpdatePaths.home.path,"PATH":"/usr/bin:/bin:/usr/sbin:/sbin"]
        helper.standardInput = FileHandle.nullDevice
        helper.standardError = FileHandle.nullDevice
        helper.standardOutput = FileHandle.nullDevice
        do { try helper.run() }
        catch { try? Data().write(to:UpdatePaths.failed,options:.atomic) }
    }
}
