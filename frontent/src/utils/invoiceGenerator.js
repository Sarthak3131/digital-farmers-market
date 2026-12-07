import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import platformConfig from '../config/platformConfig';

const toValidMoney = (value) => {
    if (value === undefined || value === null || value === '') return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
};

const round2 = (num) => Math.round((num + Number.EPSILON) * 100) / 100;

export const generateInvoice = (order) => {
    try {
        const doc = new jsPDF();
        const themeColor = "#1a5d36"; // Green
        const orderRef = String(order?.id || order?._id || order?.trackingId || "000000");

        // Header
        doc.setFontSize(22);
        doc.setTextColor(themeColor);
        doc.text(platformConfig.platformName, 20, 20);

        doc.setFontSize(10);
        doc.setTextColor(100);
        doc.text("Digital Farmers Market", 20, 26);
        let contactLineY = 31;
        if (platformConfig.supportEmail) {
            doc.text(`Email: ${platformConfig.supportEmail}`, 20, contactLineY);
            contactLineY += 5;
        }
        if (platformConfig.formattedPhoneDisplay) {
            doc.text(`Phone: ${platformConfig.formattedPhoneDisplay}`, 20, contactLineY);
        }

        // Invoice Title & Info
        doc.setFontSize(16);
        doc.setTextColor(0);
        doc.text("INVOICE", 150, 20);

        doc.setFontSize(10);
        doc.setTextColor(100);
        doc.text(`Invoice #: INV-${orderRef.slice(-6).toUpperCase()}`, 150, 28);
        doc.text(`Date: ${order.date}`, 150, 33);
        doc.text(`Time: ${order.time}`, 150, 38);

        // Line
        doc.setDrawColor(200);
        doc.line(20, 45, 190, 45);

        // Bill To
        doc.setFontSize(12);
        doc.setTextColor(0);
        doc.text("Bill To:", 20, 55);
        doc.setFontSize(10);
        doc.setTextColor(80);

        // Handle address parsing safely
        const addressLines = doc.splitTextToSize(order.deliveryAddress || "", 80);
        doc.text(addressLines, 20, 62);

        // Payment Info
        const isCodOrder = String(order?.paymentMethod || "").trim().toUpperCase() === "COD";
        const isSimulatedPayment =
            !isCodOrder &&
            (order?.isSimulatedPayment === true ||
                order?.paymentGateway === "MOCK_PAYMENT_GATEWAY" ||
                order?.rawOrder?.isSimulatedPayment === true ||
                order?.rawOrder?.paymentGateway === "MOCK_PAYMENT_GATEWAY" ||
                order?.mode === "DEVELOPMENT_MOCK_SANDBOX" ||
                order?.gateway === "MOCK_PAYMENT_GATEWAY" ||
                order?.rawOrder?.gateway === "MOCK_PAYMENT_GATEWAY");
        doc.text(`Payment Method: ${order.paymentMethod?.toUpperCase() || 'N/A'}`, 120, 62);
        doc.text(`Payment Status: ${order.paymentStatus?.toUpperCase() || 'Pending'}`, 120, 67);
        if (isSimulatedPayment) {
            doc.text("Payment Mode: Simulated Demo", 120, 72);
        }

        // Items Table
        const tableColumn = ["Item", "Qty", "Price", "Total"];
        const tableRows = [];
        const items = Array.isArray(order?.items) ? order.items : [];
        let computedItemsSubtotal = 0;

        items.forEach(item => {
            const unitPrice = round2(toValidMoney(item?.price) ?? 0);
            const qty = Number(item?.qty ?? item?.quantity ?? 0) || 0;
            const lineTotal = round2(unitPrice * qty);
            computedItemsSubtotal = round2(computedItemsSubtotal + lineTotal);

            const itemData = [
                item?.name || "Produce Item",
                qty,
                `INR ${unitPrice.toFixed(2)}`,
                `INR ${lineTotal.toFixed(2)}`
            ];
            tableRows.push(itemData);
        });

        const subtotal = round2(toValidMoney(order?.subtotal) ?? computedItemsSubtotal);
        const deliveryFee = round2(toValidMoney(order?.deliveryFee) ?? 0);
        const tax = round2(toValidMoney(order?.tax) ?? round2(subtotal * 0.05));
        const grandTotal = round2(
            toValidMoney(order?.total) ??
            toValidMoney(order?.totalAmount) ??
            round2(subtotal + deliveryFee + tax)
        );

        // Use autoTable as a function
        autoTable(doc, {
            head: [tableColumn],
            body: tableRows,
            startY: 90,
            theme: 'striped',
            headStyles: { fillColor: themeColor },
            styles: { fontSize: 10, cellPadding: 3 }
        });

        // Totals
        // Provide safe default for finalY if autoTable somehow failed to attach it (though unlikely with function call)
        const finalY = (doc.lastAutoTable && doc.lastAutoTable.finalY) || 150;

        doc.setFontSize(10);
        doc.text("Subtotal:", 130, finalY + 10);
        doc.text(`INR ${subtotal.toFixed(2)}`, 190, finalY + 10, { align: "right" });

        doc.text("Delivery:", 130, finalY + 17);
        doc.text(`INR ${deliveryFee.toFixed(2)}`, 190, finalY + 17, { align: "right" });

        doc.text("Taxes (5%):", 130, finalY + 24);
        doc.text(`INR ${tax.toFixed(2)}`, 190, finalY + 24, { align: "right" });

        // Divider Line
        doc.setDrawColor(200);
        doc.line(130, finalY + 28, 190, finalY + 28);

        doc.setFontSize(12);
        doc.setTextColor(themeColor);
        doc.setFont("helvetica", "bold");
        doc.text("Grand Total:", 130, finalY + 36);
        doc.text(`INR ${grandTotal.toFixed(2)}`, 190, finalY + 36, { align: "right" });

        // Footer
        doc.setFontSize(10);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(150);
        doc.text(`Thank you for shopping with ${platformConfig.platformName}!`, 105, 280, { align: "center" });

        // Save
        doc.save(`Invoice_${orderRef}.pdf`);
    } catch (error) {
        console.error("Invoice generation failed:", error);
        alert(`Failed to generate invoice: ${error.message}`);
    }
};
