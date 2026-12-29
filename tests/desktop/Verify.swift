import Foundation

@main struct Verify {
    static func main() throws {
        let args = CommandLine.arguments
        let trust = UpdateTrust(repository:"example/studio",arch:"arm64",key:args[1],version:args[2])!
        do {
            let release = try trust.verify(Data(contentsOf:URL(fileURLWithPath:args[3])))
            try trust.verifyFile(URL(fileURLWithPath:args[4]),release:release)
            precondition(trust.allows(URL(string:release.url)!))
        } catch { exit(1) }
        precondition(!trust.allows(URL(string:"https://github.com/example/unrelated/releases/download/v1/private")!))
        precondition(!trust.allows(URL(string:"http://github.com/example/studio/releases/latest")!))
        precondition(!trust.allows(URL(string:"https://github.com@invalid.test/example/studio/releases")!))
        let token = String(repeating:"x",count:43)
        let origin = Origin("http://127.0.0.1:4217/#entry="+token)!
        precondition(Origin("https://other-site.test/#entry="+token) == nil)
        precondition(Origin("http://127.0.0.1:70000/#entry="+token) == nil)
        precondition(!origin.allows(URL(string:"http://127.0.0.1:1234/")!))
        precondition(!origin.allows(URL(string:"http://127.0.0.1:4217@malicious.test/")!))
        precondition(origin.artifact(URL(string:"http://127.0.0.1:4217/api/workspaces/w/artifacts/a")!))
        precondition(!origin.artifact(URL(string:"http://127.0.0.1:4217/api/workspaces/w/state")!))
        let text = "http://127.0.0.1:4217/api/workspaces/w/general/t/"+String(repeating:"a",count:64)+"/download"
        precondition(origin.artifact(URL(string:text)!))
        precondition(!origin.artifact(URL(string:text+"?q=1")!))
        precondition(!origin.artifact(URL(string:text.replacingOccurrences(of:"4217",with:"4218"))!))
        precondition(Origin.pullRequest(URL(string:"https://github.com/example/studio/pull/3")!))
        precondition(!Origin.pullRequest(URL(string:"https://github.com/example/studio/pull/3?ref=1")!))
        let parent = URL(fileURLWithPath:args[3]).deletingLastPathComponent().resolvingSymlinksInPath()
        let live = parent.appendingPathComponent("live.app")
        let staged = parent.appendingPathComponent("staged.app")
        let version = { (url:URL) in url.appendingPathComponent("version") }
        for (app,stamp) in [(live,"old"),(staged,"new")] {
            try FileManager.default.createDirectory(at:app,withIntermediateDirectories:false)
            try Data(stamp.utf8).write(to:version(app))
        }
        try UpdatePaths.exchange(live,staged)
        let installed = try Data(contentsOf:version(live))
        let previous = try Data(contentsOf:version(staged))
        precondition(installed == Data("new".utf8) && previous == Data("old".utf8))
        print("verified")
    }
}
