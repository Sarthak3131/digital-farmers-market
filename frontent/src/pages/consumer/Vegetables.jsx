import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function Vegetables() {
  return (
    <CatalogLayout
      fixedCategory="Vegetables"
      title="Fresh Farm Vegetables"
      subtitle="Locally grown, hand-harvested vegetables delivered straight from regional farms."
      icon="🥦"
      showCategoryTabs={false}
    />
  );
}
