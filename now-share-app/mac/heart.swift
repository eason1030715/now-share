// Reads a Xiaomi band or watch that is broadcasting its heart rate (the standard Bluetooth Heart Rate
// service) and hands each reading to the app. Off until the owner turns it on in the menu.
import CoreBluetooth
import Foundation

final class HeartRateReader: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private static let heartService = CBUUID(string: "180D")
    private static let heartValue = CBUUID(string: "2A37")
    private static let batteryService = CBUUID(string: "180F")
    private static let batteryValue = CBUUID(string: "2A19")
    private static let savedKey = "heartDevice"
    // Only the owner's kind of device: a stranger's heart rate strap nearby must never be picked up.
    private static let names = ["xiaomi", "redmi", "mi ", "miband", "小米"]

    var onReading: ((_ values: [String: Int]) -> Void)?
    var onStatus: ((_ text: String) -> Void)?

    private var central: CBCentralManager?
    private var device: CBPeripheral?
    private var batteryTimer: Timer?

    func start() {
        guard central == nil else { return }
        central = CBCentralManager(delegate: self, queue: .main)
    }

    func stop() {
        batteryTimer?.invalidate()
        if let device { central?.cancelPeripheralConnection(device) }
        central?.stopScan()
        central = nil
        device = nil
        onStatus?("心率：關閉")
    }

    // The next search may pick a different band.
    func forget() {
        UserDefaults.standard.removeObject(forKey: Self.savedKey)
        if central != nil {
            stop()
            start()
        }
    }

    static func heartRate(from data: Data) -> Int? {
        let bytes = [UInt8](data)
        guard bytes.count >= 2 else { return nil }
        if bytes[0] & 0x01 == 0 { return Int(bytes[1]) }
        guard bytes.count >= 3 else { return nil }
        return Int(bytes[1]) | Int(bytes[2]) << 8
    }

    private func search() {
        guard let central, central.state == .poweredOn, device == nil else { return }
        onStatus?("心率：尋找手環中（手環要開啟心率廣播）")
        for known in central.retrieveConnectedPeripherals(withServices: [Self.heartService]) {
            consider(known, name: known.name)
        }
        if device == nil { central.scanForPeripherals(withServices: [Self.heartService]) }
    }

    private func consider(_ peripheral: CBPeripheral, name: String?) {
        guard device == nil else { return }
        let label = name ?? ""
        if let saved = UserDefaults.standard.string(forKey: Self.savedKey) {
            guard peripheral.identifier.uuidString == saved else { return }
        } else {
            guard Self.names.contains(where: { label.lowercased().contains($0) }) else { return }
        }
        device = peripheral
        peripheral.delegate = self
        central?.stopScan()
        central?.connect(peripheral)
    }

    private func lost() {
        batteryTimer?.invalidate()
        device = nil
        search()
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        // Turning Bluetooth off invalidates the connection without a disconnect callback.
        if central.state != .poweredOn {
            device = nil
            batteryTimer?.invalidate()
        }
        switch central.state {
        case .poweredOn: search()
        case .unauthorized: onStatus?("心率：沒有藍牙權限（系統設定 → 隱私權與安全性 → 藍牙）")
        case .poweredOff: onStatus?("心率：藍牙已關閉")
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi: NSNumber) {
        consider(peripheral, name: advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        UserDefaults.standard.set(peripheral.identifier.uuidString, forKey: Self.savedKey)
        onStatus?("心率：已連接 \(peripheral.name ?? "手環")")
        peripheral.discoverServices([Self.heartService, Self.batteryService])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        lost()
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        lost()
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for service in peripheral.services ?? [] {
            peripheral.discoverCharacteristics([Self.heartValue, Self.batteryValue], for: service)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for item in service.characteristics ?? [] {
            if item.uuid == Self.heartValue { peripheral.setNotifyValue(true, for: item) }
            if item.uuid == Self.batteryValue {
                peripheral.readValue(for: item)
                batteryTimer?.invalidate()
                batteryTimer = Timer.scheduledTimer(withTimeInterval: 600, repeats: true) { [weak peripheral] _ in
                    peripheral?.readValue(for: item)
                }
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard error == nil, let data = characteristic.value else { return }
        if characteristic.uuid == Self.heartValue, let rate = Self.heartRate(from: data), rate > 0 {
            onReading?(["heartRate": rate])
        } else if characteristic.uuid == Self.batteryValue, let level = data.first {
            onReading?(["watchBattery": Int(level)])
        }
    }
}
