/// The whole site inside the app. It has a sign-in of its own, which the site keeps in a cookie for
/// 30 days: the setup code of the widgets only reads and opens no page.
import SwiftUI
import WebKit

@MainActor @Observable
final class SitePage: NSObject {
  /// Made when the site is first opened, and kept, so that it comes back where it was left.
  private(set) var webView: WKWebView?
  private(set) var isLoading = false
  private(set) var isAway = false
  @ObservationIgnored private var home = Site.address
  @ObservationIgnored private var asked: URL?

  func open(_ home: URL) {
    guard webView == nil || home != self.home else { return }
    self.home = home
    let view = WKWebView()
    view.navigationDelegate = self
    view.uiDelegate = self
    view.allowsBackForwardNavigationGestures = true
    #if os(macOS)
      view.underPageBackgroundColor = NSColor(Color.ground)
    #else
      // No white before the first page is there.
      view.isOpaque = false
      view.backgroundColor = UIColor(Color.ground)
      view.underPageBackgroundColor = UIColor(Color.ground)
      // The site leaves room for the home indicator by itself.
      view.scrollView.contentInsetAdjustmentBehavior = .never
    #endif
    webView = view
    view.load(URLRequest(url: home))
  }

  func reload() {
    guard let webView else { return }
    if webView.url == nil || isAway {
      webView.load(URLRequest(url: asked ?? home))
    } else {
      webView.reload()
    }
  }

  /// Signs out on this device: nothing of the site stays here.
  func forget() async {
    let wasOpen = webView != nil
    webView?.stopLoading()
    webView = nil
    asked = nil
    isLoading = false
    isAway = false
    await WKWebsiteDataStore.default().removeData(
      ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    if wasOpen { open(home) }
  }

  private func openOutside(_ url: URL) {
    #if os(macOS)
      NSWorkspace.shared.open(url)
    #else
      UIApplication.shared.open(url)
    #endif
  }
}

extension SitePage: WKNavigationDelegate, WKUIDelegate {
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
    -> WKNavigationActionPolicy
  {
    // A frame within a page shows what the page wants. Without a frame it is a new window.
    guard action.targetFrame?.isMainFrame ?? true else { return .allow }
    guard let url = action.request.url else { return .cancel }
    switch Site.place(of: url, home: home) {
    case .here:
      if action.targetFrame != nil { asked = url }
      return .allow
    case .outside: openOutside(url)
    case .nowhere: break
    }
    return .cancel
  }

  /// The app has one window for the site, so a page of it that wants a new one takes this one.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    webView.load(action.request)
    return nil
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    isLoading = true
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { isAway = false }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { isLoading = false }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
    isLoading = false
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: any Error
  ) {
    isLoading = false
    // The others are no failure: a newer page took its place, or the link went outside.
    if let error = error as? URLError, error.code != .cancelled { isAway = true }
  }

  /// The system ends the page of an app that waits in the background when it needs the memory.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}

struct SiteView: View {
  let model: Model
  @Environment(\.dismiss) private var dismiss

  private var page: SitePage { model.site }

  var body: some View {
    VStack(spacing: 0) {
      #if !os(macOS)
        HStack {
          Button("Done") { dismiss() }.fontWeight(.semibold)
          Spacer()
          reload.labelStyle(.iconOnly)
        }
        .tint(Color.ink).padding(.horizontal, 16).frame(height: 44)
      #endif
      ZStack {
        if let webView = page.webView {
          WebView(webView: webView).id(ObjectIdentifier(webView)).ignoresSafeArea(edges: .bottom)
        }
        if page.isAway { away }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .background(Color.ground)
    .onAppear { model.openSite() }
    #if os(macOS)
      .frame(minWidth: 380, minHeight: 480)
      .toolbar { reload }
    #endif
  }

  private var reload: some View {
    Button("Reload", systemImage: "arrow.clockwise") { page.reload() }
      .keyboardShortcut("r")
      .opacity(page.isLoading ? 0 : 1)
      .frame(minWidth: 44, minHeight: 32)
      .overlay { if page.isLoading { ProgressView().controlSize(.small) } }
  }

  private var away: some View {
    VStack(spacing: 14) {
      Text("ktrader cannot be reached. Check your connection and try again.")
        .foregroundStyle(Color.ink).multilineTextAlignment(.center)
      Button("Try again") { page.reload() }.buttonStyle(.bordered).tint(Color.ink)
        .disabled(page.isLoading)
    }
    .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.ground)
  }
}

#if os(macOS)
  private struct WebView: NSViewRepresentable {
    let webView: WKWebView
    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
  }
#else
  private struct WebView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
  }
#endif

/// Opens the site over the numbers on an iPhone, and in a window of its own on a Mac.
struct OpenSiteButton: View {
  let model: Model
  /// Where another button comes first.
  var isSecond = false
  #if os(macOS)
    @Environment(\.openWindow) private var openWindow
  #endif

  var body: some View {
    Button {
      #if os(macOS)
        openWindow(id: "site")
      #else
        model.isSiteShown = true
      #endif
    } label: {
      Text("Open ktrader").fontWeight(.semibold)
        .foregroundStyle(isSecond ? Color.ink : Color.ground)
        .frame(maxWidth: isSecond ? 200 : 360, minHeight: 48)
        .background(isSecond ? Color.card : Color.ink, in: .capsule).contentShape(.capsule)
    }
    .buttonStyle(.plain)
  }
}
