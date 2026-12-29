import AppKit
import UserNotifications
import WebKit

private let name = "松屿工作室"
private let testing = ProcessInfo.processInfo.arguments.contains("--verify")
private let notifyKey = "PineNotifications"

@main struct Launcher {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(testing ? .prohibited : .regular)
        let delegate = Office()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}

final class Office: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate,
                    WKDownloadDelegate, UNUserNotificationCenterDelegate {
    private var window: NSWindow!
    private var web: WKWebView!
    private var status: NSTextField!
    private var origin: Origin?
    private var server: Process?
    private var lifetime: Pipe?
    private var browserPending = false
    private var output: Pipe?
    private var buffer = Data()
    private var quitting = false
    private var cleanExit = false
    private var preview: NSWindow?
    private var notificationMenu: NSMenuItem!
    private var automaticMenu: NSMenuItem!
    private let updates = UpdateService()
    private let eventNames: [String:String] = [
        "task.ready":"交付物已准备好，请核对后验收。",
        "task.defect":"验收检查发现问题，请查看报告。",
        "approval.pending":"有操作正在等待本机授权。",
        "task.accepted":"一项交付已通过验收。",
        "run.failed":"执行未完成，请查看运行记录。",
        "schedule.failed":"定时任务未完成，请检查运行记录。",
        "meeting.ended":"会议已结束，请查看纪要。",
    ]

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !testing {
            installMenus()
            UNUserNotificationCenter.current().delegate = self
        }
        let frame = NSRect(x:0,y:0,width:1280,height:820)
        window = NSWindow(contentRect: frame, styleMask: [.titled,.closable,.miniaturizable,.resizable],
                          backing: .buffered, defer: false)
        window.title = name
        window.minSize = NSSize(width:660,height:520)
        window.isReleasedWhenClosed = false
        if !testing {
            window.center()
            window.setFrameAutosaveName("PineOfficeMain")
        }
        window.backgroundColor = NSColor(calibratedRed:0.949,green:0.957,blue:0.933,alpha:1)
        let container = window.contentView!
        status = NSTextField(labelWithString:"正在启动本地工作室…")
        status.translatesAutoresizingMaskIntoConstraints = false
        status.textColor = .secondaryLabelColor
        status.font = .systemFont(ofSize:16,weight:.medium)
        container.addSubview(status)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo:container.centerXAnchor),
            status.centerYAnchor.constraint(equalTo:container.centerYAnchor)
        ])
        if !testing {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps:true)
        }
        startServer()
        if !testing {
            updates.startAutomatic()
            automaticMenu.state = updates.automatic ? .on : .off
        }
    }
    func applicationWillTerminate(_ notification:Notification) {
        if !testing && cleanExit { updates.installAtQuit() }
    }

    private func installMenus() {
        let bar = NSMenu()
        func menu(_ title:String) -> NSMenu {
            let item = NSMenuItem(title:title,action:nil,keyEquivalent:"")
            let group = NSMenu(title:title)
            item.submenu = group
            bar.addItem(item)
            return group
        }
        let app = menu(name)
        app.addItem(withTitle:"关于"+name,action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)),keyEquivalent:"")
        app.addItem(withTitle:"检查更新…",action:#selector(update),keyEquivalent:"").target = self
        app.autoenablesItems = false
        automaticMenu = app.addItem(withTitle:"自动更新",action:#selector(toggleUpdates),keyEquivalent:"")
        automaticMenu.target = self
        automaticMenu.isEnabled = updates.supported
        let backups = app.addItem(withTitle:"显示更新回滚副本",action:#selector(rollbacks),keyEquivalent:"")
        backups.target = self
        backups.isEnabled = updates.supported
        notificationMenu = app.addItem(withTitle:"系统通知",action:#selector(toggleNotifications),keyEquivalent:"")
        notificationMenu.target = self
        notificationMenu.state = UserDefaults.standard.bool(forKey:notifyKey) ? .on : .off
        app.addItem(.separator())
        app.addItem(withTitle:"隐藏"+name,action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        app.addItem(withTitle:"退出"+name,action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let edit = menu("编辑")
        for (title,selector,key) in [("撤销","undo:","z"),("重做","redo:","Z"),
                                     ("剪切","cut:","x"),("复制","copy:","c"),
                                     ("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle:title,action:NSSelectorFromString(selector),keyEquivalent:key)
        }
        let view = menu("窗口")
        view.addItem(withTitle:"在浏览器中打开本地工作室",action:#selector(openBrowser),keyEquivalent:"").target = self
        view.addItem(withTitle:"刷新工作室",action:#selector(reload),keyEquivalent:"r").target = self
        view.addItem(withTitle:"最小化",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
        view.addItem(withTitle:"关闭窗口",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        let full = view.addItem(withTitle:"切换全屏",action:#selector(NSWindow.toggleFullScreen(_:)),keyEquivalent:"f")
        full.keyEquivalentModifierMask = [.control,.command]
        NSApp.windowsMenu = view
        NSApp.mainMenu = bar
    }

    @objc private func update() { updates.check() }
    @objc private func toggleUpdates() {
        updates.toggle()
        automaticMenu.state = updates.automatic ? .on : .off
    }
    @objc private func rollbacks() { updates.showRollbacks() }
    @objc private func reload() { if origin != nil { web?.reload() } }
    @objc private func toggleNotifications() {
        if notificationMenu.state == .on { notifications(false); return }
        UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound]) { ok,_ in
            DispatchQueue.main.async {
                self.notifications(ok)
                if !ok {
                    let message = NSAlert()
                    message.messageText = "通知未开启"
                    message.informativeText = "可在系统设置的通知面板中允许松屿工作室发送提醒。"
                    message.runModal()
                }
            }
        }
    }
    private func notifications(_ enabled:Bool) {
        notificationMenu.state = enabled ? .on : .off
        UserDefaults.standard.set(enabled,forKey:notifyKey)
    }
    private func announce(_ event:String) {
        guard !testing, notificationMenu.state == .on, let text = eventNames[event] else { return }
        let content = UNMutableNotificationContent()
        content.title = name
        content.body = text
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:UUID().uuidString,
                                                                       content:content,trigger:nil))
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner,.sound])
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async {
            self.window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps:true)
            completionHandler()
        }
    }

    private func startServer() {
        guard let resources = Bundle.main.resourceURL else { NSApp.terminate(nil); return }
        origin = nil
        status.stringValue = "正在启动本地工作室…"
        web?.removeFromSuperview()
        web = nil
        buffer.removeAll()
        let child = Process(), stream = Pipe(), input = Pipe()
        let root = resources.appendingPathComponent("studio")
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let env = ProcessInfo.processInfo.environment
        if testing && (env["PINE_OFFLINE"] != "1" || env["PINE_DATA"]?.hasPrefix("/") != true) { exit(1) }
        let storage = env["PINE_STORAGE"] ?? "layerfs"
        let directory = env["PINE_DATA"].flatMap { $0.hasPrefix("/") ? $0 : nil } ?? home+(storage == "git" ? "/.pine-office" : "/.pine-office-v3")
        child.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/node")
        child.currentDirectoryURL = root
        child.arguments = ["supervisor.mjs","--port","0","--data",directory,"--storage",storage]
        if env["PINE_OFFLINE"] == "1" { child.arguments?.append("--offline") }
        let keys = ["TMPDIR","LANG","LC_ALL","CODEX_HOME","PINE_CODEX_HOME","GEMINI_API_KEY","ANTHROPIC_API_KEY"]
        var clean = env.filter { keys.contains($0.key) }
        clean["HOME"] = home
        clean["PINE_DESKTOP"] = "1"
        let tools = ["/usr/bin","/bin","/usr/sbin","/sbin","/opt/homebrew/bin","/usr/local/bin",
                     home+"/.local/bin",home+"/.cargo/bin",home+"/Library/pnpm",
                     "/Applications/Codex.app/Contents/Resources","/Applications/Docker.app/Contents/Resources/bin",
                     Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS").path]
        clean["PATH"] = tools.filter { !$0.contains(":") }.joined(separator:":")
        clean["PLAYWRIGHT_BROWSERS_PATH"] = resources.appendingPathComponent("browsers").path
        clean["PINE_LAYERFS_BIN"] = env["PINE_LAYERFS_BIN"]
        child.environment = clean
        child.standardInput = input
        child.standardOutput = stream
        child.standardError = FileHandle.nullDevice
        child.terminationHandler = { [weak self] process in
            DispatchQueue.main.async { self?.stopped(process) }
        }
        output = stream
        lifetime = input
        server = child
        stream.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async {
                guard let self, self.server === child else { return }
                self.read(data)
            }
        }
        do {
            try child.run()
            DispatchQueue.main.asyncAfter(deadline:.now()+45) { [weak self] in
                guard let self, self.server === child, self.origin == nil, child.isRunning else { return }
                self.status.stringValue = "仍在核对本地数据，请稍候…"
            }
        } catch { stopped(child) }
    }
    @objc private func openBrowser() {
        guard !quitting, !browserPending, origin != nil, server?.isRunning == true,
              let input = lifetime?.fileHandleForWriting else { NSSound.beep(); return }
        browserPending = true
        do { try input.write(contentsOf: Data("open-browser\n".utf8)) }
        catch { browserPending = false; NSSound.beep() }
    }

    private func read(_ data:Data) {
        buffer.append(data)
        while let end = buffer.firstIndex(of:0x0a) {
            let line = String(decoding: buffer[..<end],as:UTF8.self)
            buffer.removeSubrange(...end)
            if origin == nil, let source = Origin(line) {
                origin = source
                load(source)
            } else if browserPending, line.hasPrefix("PINE_BROWSER ") {
                browserPending = false
                guard !quitting, let source = Origin(String(line.dropFirst("PINE_BROWSER ".count))),
                      origin?.allows(source.entry) == true, NSWorkspace.shared.open(source.entry)
                    else { NSSound.beep(); continue }
            } else if line.hasPrefix("PINE_EVENT ") {
                announce(String(line.dropFirst("PINE_EVENT ".count)))
            }
        }
        if buffer.count > 65536 { buffer.removeAll() }
    }
    private func stopped(_ child:Process) {
        guard child === server else { return }
        output?.fileHandleForReading.readabilityHandler = nil
        server = nil
        lifetime = nil
        browserPending = false
        output = nil
        origin = nil
        if testing {
            if quitting && child.terminationStatus == 0 { print("PineOffice WKWebView verification passed"); exit(0) }
            exit(2)
        }
        if quitting {
            cleanExit = child.terminationReason == .exit && child.terminationStatus == 0
            NSApp.reply(toApplicationShouldTerminate:true)
            return
        }
        web?.removeFromSuperview()
        status.stringValue = "本地服务已停止"
        let alert = NSAlert()
        alert.messageText = "工作室暂时无法连接"
        alert.informativeText = "请确认已安装 LayerFS 2.0.1（旧版模式需要 Git），没有其他实例占用数据目录，并检查磁盘空间与目录权限。"
        alert.addButton(withTitle:"重新启动")
        alert.addButton(withTitle:"退出")
        if alert.runModal() == .alertFirstButtonReturn { startServer() } else { NSApp.terminate(nil) }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender:NSApplication) -> NSApplication.TerminateReply {
        guard let child = server, child.isRunning else { return .terminateNow }
        if !quitting {
            quitting = true
            status.stringValue = "正在停止本地服务…"
            web?.removeFromSuperview()
            // One signal only. A repeated SIGTERM would bypass Node's one-shot
            // shutdown handler while an approved operation is settling.
            do { try lifetime?.fileHandleForWriting.close() } catch { child.terminate() }
            DispatchQueue.main.asyncAfter(deadline:.now()+25) {
                guard self.server === child, child.isRunning else { return }
                let alert = NSAlert()
                alert.messageText = "本地服务仍在停止"
                alert.informativeText = "强制退出可能导致正在处理的任务需要重新核对。"
                alert.addButton(withTitle:"继续等待")
                alert.addButton(withTitle:"强制退出")
                if alert.runModal() == .alertSecondButtonReturn { kill(child.processIdentifier,SIGKILL) }
            }
        }
        return .terminateLater
    }

    private func load(_ source:Origin) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsAirPlayForMediaPlayback = false
        let content = window.contentView!
        web = WKWebView(frame:content.bounds,configuration:config)
        web.autoresizingMask = [.width,.height]
        web.navigationDelegate = self
        web.uiDelegate = self
        content.addSubview(web)
        window.makeFirstResponder(web)
        web.load(URLRequest(url:source.entry,cachePolicy:.reloadIgnoringLocalCacheData))
        if testing { verify(40) }
    }
    private func verify(_ remaining:Int) {
        guard remaining > 0 else { exit(3) }
        DispatchQueue.main.asyncAfter(deadline:.now()+0.5) {
            self.web.evaluateJavaScript("document.body && document.body.innerText.includes('本地已连接')") { result,_ in
                guard result as? Bool == true else { self.verify(remaining-1); return }
                // Verify the installed app through its authenticated web view.
                // Reading the sample head exercises the actual storage adapter.
                let probe = """
                const lobby = await (await fetch('/api/workspaces')).json()
                if (lobby.storage !== expected || lobby.workspaces.length !== 1) return false
                const path = '/api/workspaces/' + encodeURIComponent(lobby.workspaces[0].id)
                const state = await (await fetch(path+'/state?view=recent')).json()
                const root = state.roots.find(item => item.sample && item.available)
                if (!root || state.tasks.length !== 1) return false
                const version = await (await fetch(path+'/roots/'+encodeURIComponent(root.id))).json()
                return expected === 'layerfs' ? /^[0-9a-f]{66}$/.test(version.base) :
                    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(version.base)
                """
                let expected = ProcessInfo.processInfo.environment["PINE_STORAGE"] ?? "layerfs"
                self.web.callAsyncJavaScript(probe,arguments:["expected":expected],in:nil,in:.page) { outcome in
                    guard case .success(let verified) = outcome, verified as? Bool == true else { exit(4) }
                    NSApp.terminate(nil)
                }
            }
        }
    }
    private func showPreview(_ url:URL) {
        let view = WKWebView(frame:NSRect(x:0,y:0,width:980,height:660),configuration:web.configuration)
        view.navigationDelegate = self
        let panel = NSWindow(contentRect:view.bounds,styleMask:[.titled,.resizable,.closable],
                             backing:.buffered,defer:false)
        panel.title = "项目预览"
        panel.isReleasedWhenClosed = false
        panel.contentView = view
        panel.center()
        preview?.close()
        preview = panel
        panel.makeKeyAndOrderFront(nil)
        view.load(URLRequest(url:url))
    }
    func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        guard let url = action.request.url, let source = origin else { decisionHandler(.cancel); return }
        if source.allows(url), url.path.range(of:#"^/api/workspaces/[a-zA-Z0-9_-]+/roots/[a-zA-Z0-9_-]+/preview/[a-f0-9-]+/(page[2-4]\.)?(desktop|mobile)$"#,options:.regularExpression) != nil {
            if webView === web {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated { showPreview(url) }
            } else { decisionHandler(.allow) }
        } else if source.allows(url), url.path == "/", action.targetFrame?.isMainFrame == true {
            decisionHandler(.allow)
        } else if source.artifact(url), action.shouldPerformDownload || action.navigationType == .linkActivated {
            decisionHandler(.download)
        } else {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated, Origin.pullRequest(url) {
                NSWorkspace.shared.open(url)
            }
        }
    }
    func webView(_ webView:WKWebView, navigationAction:WKNavigationAction, didBecome download:WKDownload) {
        download.delegate = self
    }
    func download(_ download:WKDownload, willPerformHTTPRedirection response:HTTPURLResponse,
                  newRequest request:URLRequest, decisionHandler:@escaping (WKDownload.RedirectPolicy)->Void) {
        decisionHandler(.cancel)
    }
    func download(_ download:WKDownload, decideDestinationUsing response:URLResponse,
                  suggestedFilename:String, completionHandler:@escaping (URL?)->Void) {
        guard let url = response.url, origin?.artifact(url) == true, response.mimeType == "text/plain" else {
            completionHandler(nil)
            return
        }
        let save = NSSavePanel()
        save.nameFieldStringValue = suggestedFilename.range(of:#"^[A-Za-z0-9_-]+\.(patch|txt)$"#,
                                                            options:.regularExpression) != nil ? suggestedFilename : "pine-delivery.txt"
        save.beginSheetModal(for:window) { choice in
            completionHandler(choice == .OK ? save.url : nil)
        }
    }
    func webView(_ webView:WKWebView, requestMediaCapturePermissionFor source:WKSecurityOrigin,
                 initiatedByFrame frame:WKFrameInfo, type:WKMediaCaptureType,
                 decisionHandler:@escaping (WKPermissionDecision)->Void) {
        let allowed = source.protocol == "http" && source.host == "127.0.0.1" && source.port == origin?.port
        decisionHandler(allowed && frame.isMainFrame && type == .microphone ? .prompt : .deny)
    }
}
