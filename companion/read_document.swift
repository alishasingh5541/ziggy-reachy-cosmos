// Reads an in-memory image from stdin. Recognized words never leave the Mac.
import Foundation
import Vision

func useCPU(_ request: VNRequest) throws {
    for (stage, devices) in try request.supportedComputeStageDevices {
        if let cpu = devices.first(where: { if case .cpu = $0 { return true }; return false }) {
            request.setComputeDevice(cpu, for: stage)
        }
    }
}

// Return transient steering points. Image coordinates start at the top left.
func personTargets(_ handler: VNImageRequestHandler) throws -> [[String: Double]] {
    let faces = VNDetectFaceRectanglesRequest()
    let bodies = VNDetectHumanBodyPoseRequest()
    try useCPU(faces)
    try useCPU(bodies)
    try handler.perform([faces, bodies])
    var heads = (faces.results ?? []).filter { $0.confidence >= 0.7 && $0.boundingBox.height >= 0.07 }
        .map { CGPoint(x: $0.boundingBox.midX, y: 1 - $0.boundingBox.midY) }
    var people: [[String: Double]] = []
    for person in bodies.results ?? [] {
        let points = try person.recognizedPoints(.all)
        func midpoint(_ names: [VNHumanBodyPoseObservation.JointName]) -> CGPoint? {
            let usable = names.compactMap { points[$0] }.filter { $0.confidence >= 0.35 }
            guard !usable.isEmpty else { return nil }
            return CGPoint(x: usable.map { $0.location.x }.reduce(0,+) / Double(usable.count),
                           y: 1 - usable.map { $0.location.y }.reduce(0,+) / Double(usable.count))
        }
        guard let shoulder = midpoint([.leftShoulder,.rightShoulder]),
              let hip = midpoint([.leftHip,.rightHip]) else { continue }
        let x = (shoulder.x + hip.x) / 2, y = (shoulder.y + hip.y) / 2
        var p: [String: Double] = ["x": Double(x), "y": Double(y), "body": 1.0]
        let nose = midpoint([.nose]) ?? CGPoint(x: shoulder.x, y: shoulder.y - 0.07)
        if let i = heads.indices.min(by: { hypot(heads[$0].x-nose.x, heads[$0].y-nose.y) <
                                           hypot(heads[$1].x-nose.x, heads[$1].y-nose.y) }),
           hypot(heads[i].x-nose.x, heads[i].y-nose.y) < 0.13 {
            p["face_x"] = heads[i].x; p["face_y"] = heads[i].y
            heads.remove(at: i)
        }
        people.append(p)
    }
    return people + heads.map { ["x": $0.x, "y": $0.y, "face_x": $0.x, "face_y": $0.y, "body": 0.0] }
}

do {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    let handler = VNImageRequestHandler(data: data, options: [:])
    if CommandLine.arguments.dropFirst().first == "--person-targets" {
        FileHandle.standardOutput.write(try JSONEncoder().encode(personTargets(handler)))
        exit(0)
    }
    if CommandLine.arguments.dropFirst().first == "--speaker-position" {
        let faces = VNDetectFaceRectanglesRequest()
        try useCPU(faces)
        try handler.perform([faces])
        let visible = (faces.results ?? []).filter { $0.confidence >= 0.7 && $0.boundingBox.height >= 0.07 }
        let centers = visible.map { [Double($0.boundingBox.midX), 1.0 - Double($0.boundingBox.midY)] }
        FileHandle.standardOutput.write(try JSONEncoder().encode(centers))
        exit(0)
    }
    let recognize = VNRecognizeTextRequest()
    let locale = CommandLine.arguments.dropFirst().first ?? "en-US"
    let fastLatin = ["en", "es", "fr", "de", "it", "pt"].contains(String(locale.prefix(2)))
    recognize.recognitionLevel = fastLatin ? .fast : .accurate
    if fastLatin {
        try useCPU(recognize)
    }
    recognize.usesLanguageCorrection = false
    let supported = try recognize.supportedRecognitionLanguages()
    let preferred = Array(CommandLine.arguments.dropFirst()) + ["en-US", "es-ES"]
    var languages = [String]()
    for lang in preferred where supported.contains(lang) && !languages.contains(lang) {
        languages.append(lang)
    }
    if !languages.isEmpty { recognize.recognitionLanguages = languages }
    try handler.perform([recognize])
    let words: [[String: Any]] = (recognize.results ?? []).compactMap { observation in
        guard let candidate = observation.topCandidates(1).first, candidate.confidence >= (fastLatin ? 0.50 : 0.60) else { return nil }
        let b = observation.boundingBox
        return ["text": candidate.string, "x": b.minX, "y": b.minY, "right": b.maxX, "top": b.maxY]
    }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: words))
} catch {
    exit(1)
}
