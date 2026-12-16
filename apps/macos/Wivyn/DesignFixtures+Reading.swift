import Foundation
import WivynKit

extension DesignFixtures {
  /// A reply that uses every kind of block, then one that arrives while you watch.
  static let reading: [TranscriptItem] = [
    .message(.init(seq: 1, live: false, role: .owner, text: "Swift 6 里的 Mutex 和 actor 到底怎么选？我总是拿不准。")),
    .message(.init(seq: 2, live: false, role: .wivyn, text: readingReply)),
    .message(.init(seq: 3, live: false, role: .owner, text: "那给我一个最小的例子，缓存用 Mutex 怎么写。")),
  ]

  static let readingReply = """
    先说结论：**保护一小块状态用 `Mutex`，需要异步协作才用 actor**。两者都能消除数据竞争，区别在调用方要不要 `await`。

    ## 什么时候用 Mutex

    `Mutex` 是同步的，拿锁、改值、放锁，一行之内做完。它适合这些情况：

    - 状态很小，比如一个计数器或一张字典
    - 调用方是同步代码，不想为了读一个值把整条调用链改成 `async`
      - 典型的例子是 `Sendable` 类里的缓存
      - 还有回调风格的旧接口
    - 临界区里没有 `await`

    ## 什么时候用 actor

    1. 状态之间有不变量，要一起改
    2. 操作本身是异步的，比如边读网络边更新
    3. 想让编译器替你检查隔离，而不是靠自己记得加锁

    > actor 的每次调用都是一个挂起点。两次 `await` 之间状态可能已经变了，这叫重入，是最常见的坑。
    >
    > Mutex 没有这个问题，代价是临界区里不能等待。

    最小的写法是这样：

    ```swift
    import Synchronization

    final class Counter: Sendable {
      private let value = Mutex(0)

      // 同步调用，不需要 await
      func increment() -> Int {
        value.withLock { $0 += 1; return $0 }
      }
    }
    ```

    放在一起比较：

    | | Mutex | actor |
    | :-- | :-- | :-- |
    | 调用方式 | 同步 | `await` |
    | 重入 | 没有 | 有 |
    | 临界区里等待 | 不行 | 可以 |
    | 开销 | 约 20 ns | 一次任务切换 |

    ---

    细节可以看 [SE-0433](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0433-mutex.md)，里面解释了为什么 `Mutex` 是 ~~可复制~~ 不可复制的类型。
    """

  static let arrivingReply = """
    可以，核心就是把字典包进 `Mutex`，读和写都走 `withLock`：

    ```swift
    final class ImageCache: Sendable {
      private let store = Mutex<[URL: Data]>([:])

      func data(for url: URL) -> Data? {
        store.withLock { $0[url] }
      }

      func insert(_ data: Data, for url: URL) {
        store.withLock { $0[url] = data }
      }
    }
    ```

    有两点要留意：

    1. **不要在 `withLock` 里做慢的事**。下载、解码都放在锁外面，锁里只留一次字典读写。
    2. 两个线程可能同时发现缓存没命中，各自下载一遍。这通常无害；如果介意，把“正在下载”的任务也存进字典。

    这个类是 `Sendable` 的，可以直接传进任何任务里用，调用方一个 `await` 都不用写。
    """

  /// The reply as a model sends it: a few characters at a time, in uneven bursts.
  static func arriving() -> AsyncStream<TranscriptItem> {
    AsyncStream { continuation in
      let task = Task {
        try? await Task.sleep(for: .seconds(1.2))
        var sent = arrivingReply.startIndex
        while sent < arrivingReply.endIndex, !Task.isCancelled {
          sent = arrivingReply.index(sent, offsetBy: Int.random(in: 2...14), limitedBy: arrivingReply.endIndex) ?? arrivingReply.endIndex
          continuation.yield(.partial(.init(seq: 4, live: true, text: String(arrivingReply[..<sent]))))
          try? await Task.sleep(for: .milliseconds(Int.random(in: 0...9) == 0 ? 420 : Int.random(in: 30...110)))
        }
        continuation.yield(.message(.init(seq: 4, live: false, role: .wivyn, text: arrivingReply)))
        continuation.finish()
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }
}
