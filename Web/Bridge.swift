// One reactor instance per Web Worker. Calls are synchronous. The caller
// copies each result out of linear memory before requesting the next view.
nonisolated(unsafe) private var mesh: Mesh?
nonisolated(unsafe) private var buffer = UnsafeMutableBufferPointer<UInt8>(start: nil, count: 0)

@_cdecl("reserve")
public func reserve(_ length: Int) -> UnsafeMutablePointer<UInt8>? {
    if buffer.count < length {
        buffer.deallocate()
        buffer = .allocate(capacity: length)
    }
    return buffer.baseAddress
}

@_cdecl("parseMesh")
public func parseMesh(_ length: Int) -> Int {
    mesh = nil
    guard length > 0, length <= buffer.count,
          let parsed = try? STL.parse(Array(buffer.prefix(length))),
          !parsed.triangles.isEmpty else { return 0 }
    mesh = parsed
    return parsed.triangles.count
}

@_cdecl("extent")
public func extent(_ axis: Int) -> Double {
    guard let mesh, (0...2).contains(axis) else { return 0 }
    return mesh.boundingBox.size[axis]
}

// View order matches the drawing sheet, with the plan above the front.
private let views = [
    OrthographicView(azimuthDegrees: -90, elevationDegrees: 90),
    OrthographicView(azimuthDegrees: -45, elevationDegrees: 35.264),
    OrthographicView(azimuthDegrees: -90, elevationDegrees: 0),
    OrthographicView(azimuthDegrees: 0, elevationDegrees: 0)
]

@_cdecl("renderView")
public func renderView(_ index: Int, _ millimeters: Double, _ denominator: Double,
                       _ hidden: Int) -> Int {
    guard let mesh, views.indices.contains(index), millimeters > 0, denominator > 0 else { return 0 }
    var options = DrawingOptions()
    options.includeHiddenLines = hidden != 0
    let drawing = makeLineDrawing(mesh: mesh, view: views[index], options: options)
    let scale = 72.0 / 25.4 * millimeters / denominator
    let margin = 2 * 1.05
    let width = (drawing.bounds.size.x * scale + 2 * margin) * 25.4 / 72
    let height = (drawing.bounds.size.y * scale + 2 * margin) * 25.4 / 72
    guard width.isFinite, height.isFinite, !drawing.paths.isEmpty else { return 0 }
    let svg = drawing.svg(style: .init(
        strokeWidth: 1.05 / scale, hiddenStrokeWidth: 0.42 / scale,
        hiddenDashPattern: [4 / scale, 3 / scale], margin: margin / scale
    ))
    let sized = "<svg width=\"\(width)mm\" height=\"\(height)mm\" " + svg.dropFirst(5)
    let bytes = Array(sized.utf8)
    _ = reserve(bytes.count)
    _ = buffer.initialize(from: bytes)
    return bytes.count
}

@_cdecl("outputAddress")
public func outputAddress() -> UnsafeMutablePointer<UInt8>? {
    buffer.baseAddress
}
