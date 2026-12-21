import Foundation

/// One method of a core module. The generated `Modules` namespace declares one per method in packages/protocol.
public protocol Method {
  associatedtype Input: Encodable & Sendable
  associatedtype Output: Decodable & Sendable
  static var module: String { get }
  static var method: String { get }
}

/// One event a core module announces.
public protocol Event {
  associatedtype Payload: Decodable & Sendable
  static var module: String { get }
  static var event: String { get }
}

/// An expected failure from the core, carried as its code (`conversation_busy`, `invalid_input`, …). Codes this side
/// raises itself: `core_exited` when the process is gone, `invalid_reply` when a reply does not match its type.
public struct CoreError: Error, LocalizedError, Hashable, Sendable {
  public let code: String
  public init(_ code: String) { self.code = code }

  public var errorDescription: String? {
    Self.localizedMessage(for: code)
  }

  public static func localizedMessage(for code: String) -> String {
    switch code {
    case "invalid_api_base_url":
      return "Bot API 地址格式无效，请使用 http:// 或 https:// 开头且不要包含用户名密码。"
    case "invalid_channels_config":
      return "离桌通道配置文件 channels.json 格式有误。"
    case "telegram_not_configured":
      return "尚未配置 Telegram Bot Token。"
    case "no_paired_chats":
      return "尚未配对任何 Telegram 会话，请先生成配对码并完成绑定。"
    case "invalid_input":
      return "输入参数无效，请检查填写内容。"
    case "invalid_cron_expr":
      return "Cron 表达式格式无效，请使用标准的 5 段格式（分 时 日 月 周，例如 0 9 * * 1-5）。"
    case "invalid_script_path", "script_path_traversal_rejected":
      return "脚本路径无效，零 Token 脚本必须放在 scripts/ 目录内且使用相对路径。"
    case "invalid_hooks_json":
      return "hooks.json 存在 JSON 语法错误，请检查括号、引号或多余逗号后重新加载。"
    case "invalid_mcp_config":
      return "MCP 配置格式无效，请检查 JSON 语法及每个服务的 command 或 url。"
    case "core_exited":
      return "本机核心进程已退出，请稍候或重启 Wivyn。"
    case "invalid_reply":
      return "本机核心返回了无法解析的响应。"
    default:
      return code
    }
  }
}

/// An empty object, the input of methods that take none.
public struct Empty: Codable, Hashable, Sendable {
  public init() {}
  public init(from decoder: any Decoder) throws { _ = try decoder.container(keyedBy: AnyKey.self) }
  public func encode(to encoder: any Encoder) throws { _ = encoder.container(keyedBy: AnyKey.self) }
}

/// The `null` a method returns when it has nothing to say.
public struct Nothing: Codable, Hashable, Sendable {
  public init() {}
  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    guard container.decodeNil() else { throw DecodingError.dataCorruptedError(in: container, debugDescription: "Expected null") }
  }
  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encodeNil()
  }
}

/// Any JSON value, for the few fields the protocol leaves open (tool arguments and details).
public enum JSONValue: Codable, Hashable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() { self = .null }
    else if let value = try? container.decode(Bool.self) { self = .bool(value) }
    else if let value = try? container.decode(Double.self) { self = .number(value) }
    else if let value = try? container.decode(String.self) { self = .string(value) }
    else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
    else { self = .object(try container.decode([String: JSONValue].self)) }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .string(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    }
  }
}

extension JSONValue {
  public subscript(key: String) -> JSONValue? { if case .object(let object) = self { object[key] } else { nil } }
  public var string: String? { if case .string(let value) = self { value } else { nil } }
  public var number: Double? { if case .number(let value) = self { value } else { nil } }
  public var bool: Bool? { if case .bool(let value) = self { value } else { nil } }
  public var array: [JSONValue]? { if case .array(let value) = self { value } else { nil } }

  /// A JSON text read as a value, or nil when it is not JSON.
  public init?(parsing text: String) {
    guard let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return nil }
    self = value
  }
}

struct AnyKey: CodingKey {
  var stringValue: String
  var intValue: Int? { nil }
  init(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}
