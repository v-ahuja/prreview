import Foundation

public enum PublicationEnvelope {
    public static func make(run: JSONValue, snapshot: JSONValue) throws -> JSONValue {
        guard run["baseSha"] == snapshot["baseSha"], run["headSha"] == snapshot["headSha"], run["scope"] == snapshot["scope"] else { throw APIError(status:409,message:"The walkthrough does not match this snapshot.") }
        if run["scope"].string != "full", run["startSha"] != snapshot["startSha"] || run["endSha"] != snapshot["endSha"] { throw APIError(status:409,message:"The exact comparison endpoints changed.") }
        func pick(_ value: JSONValue, _ keys: [String]) -> JSONValue { .object(Dictionary(uniqueKeysWithValues: keys.map { ($0, value[$0]) })) }
        let fields = ["title","explanation","file","excerpt"]
        guard case .array(let slices) = run["result"]["slices"], case .array(let omissions) = run["result"]["omittedFiles"] else { throw APIError(status:422,message:"Invalid local walkthrough.") }
        let cleanSlices: [JSONValue] = slices.map { slice in
            var data: [String:JSONValue] = [:]
            for key in fields + ["navLabel","takeaway","risk","riskReason","importance","importanceReason","next"] { data[key] = slice[key] }
            if data["next"] == .null { data["next"] = .string("") }
            if case .array(let beats) = slice["beats"] { data["beats"] = .array(beats.map { pick($0,["title","text","excerpt"]) }) }
            return .object(data)
        }
        var data: [String:JSONValue] = ["schemaVersion":.number(1),"snapshotId":snapshot["id"],"baseSha":run["baseSha"],"headSha":run["headSha"],"scope":run["scope"],
            "runner":run["runner"],"model":run["model"],"generatedAt":run["createdAt"],"result":.object(["anchor":pick(run["result"]["anchor"],fields + ["rule"]),"slices":.array(cleanSlices),"omittedFiles":.array(omissions.map { pick($0,["file","reason"]) })])]
        if run["scope"].string != "full" { data["startSha"] = run["startSha"]; data["endSha"] = run["endSha"] }
        return .object(data)
    }
}
