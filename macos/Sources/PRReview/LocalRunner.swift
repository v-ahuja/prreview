import Foundation
import PRReviewCore

struct LocalRunner: Sendable {
    let bridge: String
    func run(_ input: JSONValue) async throws -> JSONValue {
        try await Task.detached {
            guard FileManager.default.fileExists(atPath: bridge), bridge.hasSuffix("pr-native-bridge.js") else { throw APIError(status: 422, message: "Choose app/bin/pr-native-bridge.js in Settings.") }
            let process = Process(); process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            process.arguments = ["node", bridge]
            var environment = ProcessInfo.processInfo.environment
            // GUI launches omit Homebrew's PATH. A user explicitly chooses this
            // local bridge; service responses can never select executable paths.
            environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (environment["PATH"] ?? "/usr/bin:/bin")
            for key in environment.keys where key.hasPrefix("SHARING_") || key.hasPrefix("SUPABASE_") || key.hasPrefix("WALKTHROUGH_SERVICE_") || ["DATABASE_URL","SESSION_ENCRYPTION_KEY"].contains(key) { environment.removeValue(forKey: key) }
            process.environment = environment
            let stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
            process.standardInput = stdin; process.standardOutput = stdout; process.standardError = stderr
            try process.run()
            // Read both output streams concurrently so a verbose CLI cannot
            // fill stderr and deadlock the parent while stdout is being read.
            async let output = Task.detached { stdout.fileHandleForReading.readDataToEndOfFile() }.value
            async let errors = Task.detached { stderr.fileHandleForReading.readDataToEndOfFile() }.value
            try stdin.fileHandleForWriting.write(contentsOf: JSONEncoder().encode(input)); try stdin.fileHandleForWriting.close()
            let data = await output, diagnostics = await errors
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { throw APIError(status: 422, message: String(data: diagnostics.prefix(4000), encoding: .utf8) ?? "Local generation failed.") }
            return try JSONDecoder().decode(JSONValue.self, from: data)
        }.value
    }
}
