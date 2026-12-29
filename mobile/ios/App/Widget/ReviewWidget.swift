import PhoneLogic
import SwiftUI
import WidgetKit

/// How many topics today has and how many cards are due, on the home screen and the lock screen.
@main
struct ReviewWidget: Widget {

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "review", provider: Counts()) { CountView(count: $0.count) }
            .configurationDisplayName("widget_label")
            .description("widget_description")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryInline, .accessoryCircular, .accessoryRectangular])
    }
}

struct Counted: TimelineEntry {
    let date: Date
    let count: DueCount

    init(_ look: WidgetPlan.Look) {
        date = Date(timeIntervalSince1970: TimeInterval(look.at))
        count = look.count
    }

    /// Shown while the phone cannot read yet, and in the list of widgets.
    private init(sample: DueCount) {
        date = Date()
        count = sample
    }

    static let sample = Counted(sample: .sample)
}

/// Every look until the words change no more, each at its moment. The app asks for new ones when it learns something.
struct Counts: TimelineProvider {

    private static func plan() -> WidgetPlan? { PhoneStore.read()?.widget(.now) }

    func placeholder(in context: Context) -> Counted { .sample }

    func getSnapshot(in context: Context, completion: @escaping (Counted) -> Void) {
        completion(context.isPreview ? .sample : Self.plan().map { Counted($0.looks[0]) } ?? .sample)
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Counted>) -> Void) {
        guard let plan = Self.plan() else {
            let unknown = WidgetPlan.make(.in, due: nil, contact: 0, now: .now, zone: .current)
            completion(Timeline(entries: [Counted(unknown.looks[0])], policy: .after(Date().addingTimeInterval(900))))
            return
        }
        completion(Timeline(entries: plan.looks.map(Counted.init), policy: plan.goesOn ? .atEnd : .never))
    }
}

struct CountView: View {

    let count: DueCount
    @Environment(\.widgetFamily) private var family

    private var isNumber: Bool { count.words == .count }
    private var both: Bool { count.topics > 0 && count.cards > 0 }

    var body: some View {
        look
            .containerBackground(for: .widget) { Color("Card") }
            .widgetURL(Self.address(count.goal))
    }

    private static func address(_ goal: DueCount.Goal) -> URL {
        URL(string: (Bundle.main.object(forInfoDictionaryKey: "TMPage") as? String ?? "") + goal.rawValue)!
    }

    @ViewBuilder private var look: some View {
        switch family {
        case .accessoryInline: Text(Words.of(count))
        case .accessoryCircular: circle
        case .accessoryRectangular: lines
        case .systemMedium where isNumber: beside
        default:
            if isNumber { above } else { said }
        }
    }

    // The home screen: one or two numbers, each with its unit under it, or words. Everything in the middle.

    /// The numbers stay on one line, also when the words under one of them need two.
    private var beside: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if count.topics > 0 { Link(destination: Self.address(.today)) { topics.frame(maxWidth: .infinity) } }
            if count.cards > 0 { Link(destination: Self.address(.review)) { cards.frame(maxWidth: .infinity) } }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay { if both { Color("Line").frame(width: 1).padding(.vertical, 12) } }
    }

    /// Here the phone takes one address for the whole widget.
    private var above: some View {
        VStack(spacing: 0) {
            if count.topics > 0 { topics.frame(maxWidth: .infinity, maxHeight: .infinity) }
            if both { Color("Line").frame(height: 1).padding(.horizontal, 20) }
            if count.cards > 0 { cards.frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
    }

    private var topics: CountColumn { CountColumn(number: count.topics, unit: Words.topicsUnit(count), sentence: Words.topics(count)) }
    private var cards: CountColumn { CountColumn(number: count.cards, unit: Words.cardsUnit(count), sentence: Words.cards(count)) }

    private var said: some View {
        VStack(spacing: 8) {
            Image("Mark")
                .resizable()
                .frame(width: 28, height: 28)
                .foregroundStyle(Color("InkSoft"))
                .accessibilityHidden(true)
            Text(Words.of(count))
                .font(.headline)
                .foregroundStyle(Color("Ink"))
                .multilineTextAlignment(.center)
                .lineLimit(3)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // The lock screen

    /// Too small for words: the mark alone when there is no number.
    private var circle: some View {
        ZStack {
            AccessoryWidgetBackground()
            if isNumber {
                Text(Words.number(count.topics > 0 ? count.topics : count.cards))
                    .font(.title2.weight(.medium))
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .padding(6)
            } else {
                Image("Mark").resizable().frame(width: 26, height: 26)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Words.of(count))
    }

    private var lines: some View {
        HStack(spacing: 8) {
            Image("Mark").resizable().frame(width: 22, height: 22).accessibilityHidden(true)
            Text(Words.brief(count))
                .font(.headline)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A number with its unit under it. It shrinks before it is cut: a count without its last digits is another count.
private struct CountColumn: View {

    let number: Int64
    let unit: String
    let sentence: String
    @ScaledMetric(relativeTo: .largeTitle) private var large = 38.0

    var body: some View {
        VStack(spacing: 0) {
            Text(Words.number(number))
                .font(.system(size: large, weight: .medium))
                .foregroundStyle(Color("Count"))
                .lineLimit(1)
                .minimumScaleFactor(0.3)
            Text(unit)
                .font(.footnote)
                .foregroundStyle(Color("InkSoft"))
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        }
        .multilineTextAlignment(.center)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(sentence)
    }
}
